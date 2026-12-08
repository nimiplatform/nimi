// @nimi-authority: rule.nimi.platform.app-ecosystem.scaffold-web-carrier
// @nimi-authority: rule.nimi.platform.app-ecosystem.hosted-web-coordination
const browserPrefix = '/api/runtime-access/browser/v1/';
const runtimePrefix = '/api/runtime-access/';
const contextPath = runtimePrefix + 'context';
const cookieName = '__Host-nimi_rc';
const clearCookie =
  cookieName + '=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT';

export function validateWebCredentialMode(mode) {
  if (mode === undefined || mode === 'same-origin-cookie') return mode;
  throw new Error('Unknown Web credential mode.');
}

function parseUrl(value) {
  try { return new URL(value); } catch { return null; }
}

function realmPath(pathname) {
  return pathname.startsWith(browserPrefix)
    ? runtimePrefix + pathname.slice(browserPrefix.length)
    : pathname;
}

export function isWebCoordinationPath(method, pathname) {
  pathname = realmPath(pathname);
  if (method === 'GET') {
    return pathname === '/api/runtime-access/context'
      || /^\/api\/runtime-access\/connections\/[A-Za-z0-9_-]+$/u.test(pathname)
      || /^\/api\/auth\/runtime-clients\/[A-Za-z0-9_.-]+$/u.test(pathname);
  }
  return method === 'POST' && (pathname === '/api/runtime-access/token'
    || pathname === '/api/runtime-access/context/end'
    || pathname === '/api/runtime-access/connections');
}

export function isWebCoordinationCleanup(method, pathname) {
  const path = realmPath(pathname);
  return (method === 'GET' && path === contextPath) || (method === 'POST' && path === contextPath + '/end');
}

function httpsOrigin(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.origin === value ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

function reject(message, status) {
  return new Response(message, { status, headers: { 'Cache-Control': 'no-store' } });
}

function json(body, status = 200, extraHeaders) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...extraHeaders } });
}

function invalidContext(clear = false) {
  return json(
    { reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' },
    401,
    clear ? { 'Set-Cookie': clearCookie } : undefined,
  );
}

function readCookie(request) {
  const values = (request.headers.get('cookie') ?? '')
    .split(';')
    .map(item => item.trim())
    .filter(item => item.startsWith(cookieName + '='));
  if (values.length === 0) return { hasRaw: false, parsed: null };
  if (values.length !== 1) return { hasRaw: true, parsed: null };
  const parts = values[0].slice(cookieName.length + 1).split('|');
  if (parts.length !== 5 || !/^[A-Za-z0-9_-]+$/u.test(parts[3]) || !/^[A-Za-z0-9_-]{43}$/u.test(parts[4])) {
    return { hasRaw: true, parsed: null };
  }
  const [origin, realm, clientId, id, token] = parts;
  return { hasRaw: true, parsed: { origin, realm, clientId, id, token } };
}

function revoke(realm, site, token) {
  return forward(realm, contextPath + '/end', 'POST', new Headers({ origin: site, authorization: 'Bearer ' + token }));
}

async function attachClearIfConfirmedInvalid(response, clearOnOk = false) {
  if (clearOnOk && response.ok) {
    const headers = new Headers(response.headers);
    headers.append('Set-Cookie', clearCookie);
    return new Response(response.body, { status: response.status, headers });
  }
  if (response.status !== 401) return response;
  const text = await response.text();
  let reasonCode;
  try { reasonCode = JSON.parse(text)?.reasonCode; } catch { reasonCode = undefined; }
  const headers = new Headers(response.headers);
  if (reasonCode === 'RUNTIME_CLIENT_CONTEXT_INVALID') headers.append('Set-Cookie', clearCookie);
  return new Response(text, { status: response.status, headers });
}

async function readContext(realm, headers, site, env) {
  const result = await forward(realm, contextPath, 'GET', headers);
  if (!result.ok) return result;
  const context = await result.json().catch(() => null);
  const source = context?.source;
  if (!source || source.kind !== 'web' || source.role !== 'app' || source.origin !== site
    || source.clientId !== context.clientId || source.appId !== context.appId
    || source.appId !== env.NIMI_WEB_APP_ID || source.clientId !== env.NIMI_WEB_CLIENT_ID
    || source.redirectUri !== env.NIMI_WEB_REDIRECT_URI || context.realmEnvironmentId !== env.NIMI_WEB_REALM_ENVIRONMENT_ID
    || !context.accountId || !/^[A-Za-z0-9_-]+$/u.test(context.contextId ?? '')
    || !(Date.parse(context.expiresAt) > Date.now())) return invalidContext();
  const {
    accountId,
    appId,
    clientId,
    contextId,
    displayName,
    expiresAt,
    ownerApprovedBindingId = null,
    primary,
    realmEnvironmentId,
    stunUrls,
  } = context;
  return {
    accountId,
    appId,
    clientId,
    contextId,
    displayName,
    expiresAt,
    ownerApprovedBindingId,
    primary,
    realmEnvironmentId,
    source,
    stunUrls,
  };
}

async function browserCoordination(request, path, site, realm, env) {
  if (!env.NIMI_WEB_CLIENT_ID || !env.NIMI_WEB_APP_ID || !env.NIMI_WEB_REALM_ENVIRONMENT_ID
    || parseUrl(env.NIMI_WEB_REDIRECT_URI)?.origin !== site) {
    return reject('Browser coordination source is not configured', 503);
  }
  if (request.headers.get('sec-fetch-site') !== 'same-origin' || request.headers.has('authorization')
    || (request.method === 'POST' && request.headers.get('origin') !== site)) {
    return reject('A same-origin browser request is required', 403);
  }
  const headers = new Headers({ accept: 'application/json', origin: site });
  const { hasRaw, parsed: current } = readCookie(request);
  const sameScope = Boolean(current && current.origin === site && current.realm === realm && current.clientId === env.NIMI_WEB_CLIENT_ID);

  if (path === runtimePrefix + 'token') {
    const body = await request.json().catch(() => null);
    if (!body || body.clientId !== env.NIMI_WEB_CLIENT_ID || body.redirectUri !== env.NIMI_WEB_REDIRECT_URI) {
      return reject('Invalid App callback or client', 400);
    }
    headers.set('content-type', 'application/json');
    const result = await forward(realm, path, 'POST', headers, JSON.stringify(body));
    if (!result.ok) return result;
    const token = await result.json().catch(() => null);
    if (!token || !/^[A-Za-z0-9_-]{43}$/u.test(token.contextToken ?? '')) return invalidContext();
    headers.set('authorization', 'Bearer ' + token.contextToken);
    const context = await readContext(realm, headers, site, env);
    if (context instanceof Response || context.contextId !== token.contextId || context.accountId !== token.accountId
      || context.realmEnvironmentId !== token.realmEnvironmentId || context.appId !== token.appId
      || context.clientId !== body.clientId || context.clientId !== token.clientId || context.source.redirectUri !== body.redirectUri) {
      await (await revoke(realm, site, token.contextToken)).body?.cancel();
      return context instanceof Response ? context : invalidContext();
    }
    // Only retire a prior token issued for this exact origin/realm/client; allow overwriting
    // a foreign-port localhost development cookie without attempting cross-origin revocation.
    if (sameScope && current.token !== token.contextToken) {
      const retired = await revoke(realm, site, current.token);
      const alreadyInvalid = retired.status === 401
        && (await retired.clone().json().catch(() => null))?.reasonCode === 'RUNTIME_CLIENT_CONTEXT_INVALID';
      if (!retired.ok && !alreadyInvalid) {
        await (await revoke(realm, site, token.contextToken)).body?.cancel();
        return retired;
      }
      await retired.body?.cancel();
    }
    const cookie = cookieName + '=' + [site, realm, context.clientId, context.contextId, token.contextToken].join('|')
      + '; Path=/; Secure; HttpOnly; SameSite=Strict; Expires=' + new Date(context.expiresAt).toUTCString();
    return json(context, 200, { 'Set-Cookie': cookie });
  }

  const expected = request.headers.get('x-nimi-expected-context-id');
  if (current && !sameScope) {
    // Cookies ignore ports on localhost. A probe without an expected context reports
    // no session for this port without clearing the other port's cookie.
    if (path === contextPath && expected === null) return invalidContext(false);
    return json({ reasonCode: 'RUNTIME_CLIENT_CONTEXT_MISMATCH' }, 409);
  }
  if (!current) return invalidContext(hasRaw && expected === null);
  headers.set('authorization', 'Bearer ' + current.token);
  if (expected === null && path !== contextPath) return reject('Expected context is required', 400);
  if (expected !== null && expected !== current.id) return json({ reasonCode: 'RUNTIME_CLIENT_CONTEXT_MISMATCH' }, 409);
  // Realm permits revocation even after an App's source is paused.
  if (path === contextPath + '/end') {
    return attachClearIfConfirmedInvalid(await forward(realm, path, 'POST', headers), true);
  }
  if (path === contextPath) {
    const context = await readContext(realm, headers, site, env);
    if (context instanceof Response) {
      return expected === null ? attachClearIfConfirmedInvalid(context) : context;
    }
    if (current.id !== context.contextId || current.clientId !== context.clientId) return invalidContext(expected === null);
    return json(context);
  }
  if (request.headers.has('content-type')) headers.set('content-type', request.headers.get('content-type'));
  return forward(realm, path, request.method, headers, request.body);
}

export async function handleNimiWebCoordination({ request, env, allowLoopbackRealm = false }) {
  const source = new URL(request.url);
  if (!isWebCoordinationPath(request.method, source.pathname)) return reject('Not found', 404);

  const site = httpsOrigin(env.NIMI_WEB_ORIGIN);
  const local = allowLoopbackRealm ? parseUrl(env.NIMI_REALM_URL) : null;
  const realm = httpsOrigin(env.NIMI_REALM_URL) ?? (local?.protocol === 'http:' && local.origin === env.NIMI_REALM_URL
    && ['localhost', '127.0.0.1', '[::1]'].includes(local.hostname) ? local.origin : undefined);
  if (!site || !realm || site === realm) return reject('Coordination is not configured', 503);
  const origin = request.headers.get('origin');
  if (source.origin !== site || (origin !== null && origin !== site)) return reject('Origin is not allowed', 403);
  if (source.pathname.startsWith(browserPrefix)) {
    if (source.search) return reject('Unexpected coordination query', 400);
    return browserCoordination(request, realmPath(source.pathname), site, realm, env);
  }

  const headers = new Headers();
  for (const name of ['accept', 'authorization', 'content-type', 'origin']) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  return forward(realm, source.pathname + source.search, request.method, headers, request.body);
}

async function forward(realm, path, method, headers, body) {
  const target = new URL(path, realm);
  let upstream;
  try {
    upstream = await fetch(target, {
      method, headers, redirect: 'manual',
      ...(body ? { body, duplex: 'half' } : {}),
    });
  } catch {
    return reject('Realm coordination is unavailable', 502);
  }
  if (upstream.status >= 300 && upstream.status < 400) {
    await upstream.body?.cancel();
    return reject('Unexpected coordination redirect', 502);
  }

  const responseHeaders = new Headers({ 'Cache-Control': 'no-store' });
  for (const name of ['content-type', 'retry-after']) {
    const value = upstream.headers.get(name);
    if (value !== null) responseHeaders.set(name, value);
  }
  return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
}
