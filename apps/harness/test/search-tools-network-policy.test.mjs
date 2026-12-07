import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { link, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import * as http from 'node:http';
import * as https from 'node:https';
import * as net from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { NimiElectronLocalAppHostError } from '@nimiplatform/kit/shell/electron/main';
import { openHarness } from '../dist-electron/harness.js';
import {
  classifyFetchHost,
  classifyFetchIP,
  parseScutilProxyOutput,
  parseWindowsProxySettings,
  resolveFetchProxyUrl,
  searchTools,
} from '../dist-electron/search-tools.js';

function startServer(server) {
  const sockets = new Set();
  server.on('connection', sock => {
    sockets.add(sock);
    sock.once('close', () => sockets.delete(sock));
  });
  return new Promise((resolvePromise, rejectPromise) => {
    server.once('error', rejectPromise);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolvePromise({
        port: addr.port,
        close: () => new Promise(r => {
          server.close(() => r());
          server.closeAllConnections?.();
          for (const s of sockets) s.destroy();
        }),
      });
    });
  });
}

function resolveOpenSslBin() {
  if (process.env.OPENSSL_BIN) return process.env.OPENSSL_BIN;
  if (process.platform === 'win32') {
    for (const candidate of [
      'C:\\Program Files\\Git\\usr\\bin\\openssl.exe',
      'C:\\Program Files (x86)\\Git\\usr\\bin\\openssl.exe',
    ]) {
      if (existsSync(candidate)) return candidate;
    }
  }
  return 'openssl';
}

function generateSelfSignedCert(commonName, sanEntry = `DNS:${commonName}`) {
  const dir = mkdtempSync(join(tmpdir(), 'harness-tls-test-'));
  const keyPath = join(dir, 'key.pem');
  const certPath = join(dir, 'cert.pem');
  try {
    execFileSync(resolveOpenSslBin(), [
      'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1',
      '-nodes', '-keyout', keyPath, '-out', certPath, '-days', '1',
      '-subj', `/CN=${commonName}`,
      '-addext', `subjectAltName=${sanEntry}`,
    ], { stdio: 'ignore' });
    return {
      key: readFileSync(keyPath),
      cert: readFileSync(certPath),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('classifyFetchIP and classifyFetchHost allow Fake-IP & Tailscale, gate loopback & LAN, block metadata', () => {
  // Clash/Surge Fake-IP (198.18.0.0/15) and Tailscale/CGNAT (100.64.0.0/10) are allowed.
  for (const allowed of [
    '93.184.216.34',
    '198.18.0.1',
    '198.18.42.99',
    '198.19.255.254',
    '::ffff:198.18.0.10',
    '100.64.0.1',
    '100.100.100.100',
    '100.127.255.254',
    '::ffff:100.64.12.34',
  ]) {
    assert.equal(classifyFetchIP(allowed), 'allowed', `expected ${allowed} to be allowed`);
  }

  // Cloud metadata, link-local, unspecified, multicast, and obfuscated hosts stay hard-blocked.
  for (const blockedIP of [
    '169.254.169.254',
    '169.254.1.1',
    '::ffff:169.254.169.254',
    'fe80::1',
    'fd00:ec2::254',
    '0.0.0.0',
    '::',
    '224.0.0.1',
    '255.255.255.255',
    'ff02::1',
  ]) {
    assert.equal(classifyFetchIP(blockedIP), 'blocked', `expected ${blockedIP} to be blocked`);
  }
  for (const blockedHost of [
    'metadata.google.internal',
    'sub.metadata.google.internal',
    'metadata.goog',
    'instance-data.ec2.internal',
    '2130706433',
    '0x7f000001',
    '017700000001',
  ]) {
    assert.equal(classifyFetchHost(blockedHost), 'blocked', `expected host ${blockedHost} to be blocked`);
  }

  // Loopback requires explicit authorization.
  for (const loopback of ['127.0.0.1', '127.0.0.99', '::1', '::ffff:127.0.0.1', 'localhost', 'dev.localhost']) {
    assert.equal(classifyFetchHost(loopback), 'loopback', `expected ${loopback} to classify as loopback`);
  }

  // Private LAN requires explicit authorization.
  for (const lan of ['10.0.0.5', '172.16.0.1', '192.168.1.20', 'fc00::1', 'fd12::1', 'gpu-box.local']) {
    assert.equal(classifyFetchHost(lan), 'private-lan', `expected ${lan} to classify as private-lan`);
  }
});

test('web_fetch admits Clash Fake-IP and Tailscale while hard-blocking cloud metadata even when approvals are open', async () => {
  const seen = [];
  const fetchImpl = async url => {
    seen.push(url);
    return new Response(`fetched:${url}`, { status: 200, headers: { 'content-type': 'text/plain' } });
  };
  const dnsLookupImpl = async host => {
    if (host === 'clash.example') return [{ address: '198.18.0.42', family: 4 }];
    if (host === 'tailscale.example') return [{ address: '100.64.10.20', family: 4 }];
    if (host === 'meta-rebind.example') return [{ address: '169.254.169.254', family: 4 }];
    if (host === 'meta-v6.example') return [{ address: 'fd00:ec2::254', family: 6 }];
    return [{ address: '93.184.216.34', family: 4 }];
  };

  let authCalls = 0;
  const tools = searchTools(tmpdir(), new AbortController().signal, {
    fetchImpl,
    dnsLookupImpl,
    allowLoopbackFetch: true,
    allowPrivateNetworkFetch: true,
    authorizeLocalOrPrivateFetch: () => {
      authCalls += 1;
      return true;
    },
  }).tools;
  const webFetch = input => tools.find(tool => tool.name === 'web_fetch').execute(input, {}, {});

  // Fake-IP and Tailscale succeed cleanly without invoking local/private authorization.
  for (const url of [
    'https://clash.example/doc',
    'https://tailscale.example/doc',
    'http://198.18.0.99/page',
    'http://100.64.2.5:8080/api',
  ]) {
    const res = await webFetch({ url });
    const payload = JSON.parse(res.output[0].text);
    assert.equal(payload.status, 200);
    assert.equal(payload.text, `fetched:${url}`);
  }
  assert.equal(authCalls, 0);

  // Cloud metadata and non-HTTP(S) schemes remain unconditionally blocked even with allow flags & approval callback.
  for (const blockedUrl of [
    'http://169.254.169.254/latest/meta-data/',
    'https://169.254.169.254/latest/meta-data/',
    'http://[fd00:ec2::254]/latest/meta-data/',
    'http://metadata.google.internal/computeMetadata/v1/',
    'https://meta-rebind.example/secret',
    'https://meta-v6.example/secret',
    'file:///etc/passwd',
    'ftp://example.com/file',
  ]) {
    await assert.rejects(webFetch({ url: blockedUrl }));
  }
  assert.equal(authCalls, 0, 'blocked metadata targets must never reach local/private approval callback');
  assert.equal(seen.length, 4, 'blocked targets must never call fetchImpl');
});

test('web_fetch enforces explicit authorization boundary for localhost, private LAN, DNS rebind, and redirects', async () => {
  const fetchImpl = async url => {
    if (url === 'https://public.example/redirect-local') {
      return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:8080/internal-admin' } });
    }
    if (url === 'https://public.example/redirect-lan') {
      return new Response(null, { status: 302, headers: { location: 'http://192.168.1.1/router' } });
    }
    return new Response(`ok:${url}`, { status: 200, headers: { 'content-type': 'text/plain' } });
  };
  const dnsLookupImpl = async host => {
    if (host === 'rebind-local.example') return [{ address: '127.0.0.1', family: 4 }];
    if (host === 'rebind-lan.example') return [{ address: '192.168.1.50', family: 4 }];
    return [{ address: '93.184.216.34', family: 4 }];
  };

  // 1. Default (no explicit authorization): blocks localhost, LAN, DNS rebind to local/LAN, and redirects to local/LAN.
  const deniedTools = searchTools(tmpdir(), new AbortController().signal, { fetchImpl, dnsLookupImpl }).tools;
  const runDenied = input => deniedTools.find(tool => tool.name === 'web_fetch').execute(input, {}, {});
  for (const url of [
    'http://127.0.0.1:8080/health',
    'http://[::1]:8080/health',
    'http://localhost:3000/',
    'http://192.168.1.20:8188/',
    'http://10.0.0.5:11434/',
    'http://[fd12::1]:8188/',
    'https://rebind-local.example/secret',
    'https://rebind-lan.example/secret',
    'https://public.example/redirect-local',
    'https://public.example/redirect-lan',
  ]) {
    await assert.rejects(runDenied({ url }), /local or private/, `expected ${url} to require explicit authorization`);
  }

  // 2. Explicit authorization callback sees exact metadata and can approve or deny selectively,
  //    invoked ONCE per redirect hop (not double-invoked).
  const seenAuth = [];
  const gatedTools = searchTools(tmpdir(), new AbortController().signal, {
    fetchImpl,
    dnsLookupImpl,
    authorizeLocalOrPrivateFetch: req => {
      seenAuth.push(req);
      // Approve direct local/LAN fetches and approved redirect to localhost; deny redirect to LAN.
      return !req.isRedirect || req.category === 'loopback';
    },
  }).tools;
  const runGated = input => gatedTools.find(tool => tool.name === 'web_fetch').execute(input, {}, {});

  const localRes = await runGated({ url: 'http://127.0.0.1:8080/health' });
  assert.equal(JSON.parse(localRes.output[0].text).text, 'ok:http://127.0.0.1:8080/health');

  const lanRes = await runGated({ url: 'http://192.168.1.20:8188/api' });
  assert.equal(JSON.parse(lanRes.output[0].text).text, 'ok:http://192.168.1.20:8188/api');

  // Approved redirect invokes authorizeLocalOrPrivateFetch exactly ONCE (not twice!).
  const approvedRedirectRes = await runGated({ url: 'https://public.example/redirect-local' });
  assert.equal(JSON.parse(approvedRedirectRes.output[0].text).text, 'ok:http://127.0.0.1:8080/internal-admin');

  // Denied redirect rejects cleanly.
  await assert.rejects(runGated({ url: 'https://public.example/redirect-lan' }), /explicit user approval/);

  assert.equal(seenAuth.length, 4);
  assert.deepEqual(
    seenAuth.map(({ category, isRedirect, resolvedAddress }) => ({ category, isRedirect, resolvedAddress })),
    [
      { category: 'loopback', isRedirect: false, resolvedAddress: '127.0.0.1' },
      { category: 'private-lan', isRedirect: false, resolvedAddress: '192.168.1.20' },
      { category: 'loopback', isRedirect: true, resolvedAddress: '127.0.0.1' },
      { category: 'private-lan', isRedirect: true, resolvedAddress: '192.168.1.1' },
    ],
  );
});

test('proxy resolution supports env vars, ALL_PROXY, NO_PROXY, and macOS/Windows system proxy parsing', () => {
  const httpsTarget = new URL('https://api.example.com/v1');
  const httpTarget = new URL('http://docs.example.com/page');
  const localTarget = new URL('http://127.0.0.1:8080/local');
  const metaTarget = new URL('http://169.254.169.254/latest/meta-data/');

  // Env HTTP_PROXY / HTTPS_PROXY / ALL_PROXY / NO_PROXY
  assert.equal(
    resolveFetchProxyUrl(httpsTarget, { HTTPS_PROXY: 'http://127.0.0.1:7890' })?.href,
    'http://127.0.0.1:7890/',
  );
  assert.equal(
    resolveFetchProxyUrl(httpsTarget, { ALL_PROXY: 'socks5://127.0.0.1:7891' })?.href,
    'socks5://127.0.0.1:7891',
  );
  assert.equal(
    resolveFetchProxyUrl(httpTarget, { HTTP_PROXY: 'http://127.0.0.1:7890', NO_PROXY: '.example.com' }),
    null,
  );
  assert.equal(
    resolveFetchProxyUrl(localTarget, { HTTP_PROXY: 'http://127.0.0.1:7890' }),
    null,
  );
  assert.equal(
    resolveFetchProxyUrl(metaTarget, { HTTP_PROXY: 'http://127.0.0.1:7890' }),
    null,
  );

  // macOS scutil --proxy parser
  const macSnap = parseScutilProxyOutput(`
<dictionary> {
  ExceptionsList : <array> {
    0 : 127.0.0.1
    1 : 192.168.0.0/16
    2 : 169.254/16
    3 : *.local
    4 : <local>
  }
  HTTPEnable : 1
  HTTPPort : 7890
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7890
  HTTPSProxy : 127.0.0.1
  SOCKSEnable : 1
  SOCKSPort : 7891
  SOCKSProxy : 127.0.0.1
}
`);
  assert.equal(macSnap.httpProxy, 'http://127.0.0.1:7890');
  assert.equal(macSnap.httpsProxy, 'http://127.0.0.1:7890');
  assert.equal(macSnap.socksProxy, 'socks5://127.0.0.1:7891');
  assert.equal(macSnap.excludeSimple, true);
  assert.equal(resolveFetchProxyUrl(httpsTarget, {}, macSnap)?.href, 'http://127.0.0.1:7890/');
  assert.equal(resolveFetchProxyUrl(new URL('http://intranet/status'), {}, macSnap), null);
  assert.equal(resolveFetchProxyUrl(new URL('http://192.168.1.10/status'), {}, macSnap), null);

  // Windows WinINET / WinHTTP parser
  const winSnap = parseWindowsProxySettings('http=127.0.0.1:8080;https=127.0.0.1:8443;socks=127.0.0.1:1080', 'localhost;127.*;10.*;<local>');
  assert.equal(winSnap.httpProxy, 'http://127.0.0.1:8080');
  assert.equal(winSnap.httpsProxy, 'http://127.0.0.1:8443');
  assert.equal(winSnap.socksProxy, 'socks5://127.0.0.1:1080');
  assert.equal(winSnap.excludeSimple, true);
  assert.equal(resolveFetchProxyUrl(httpsTarget, {}, winSnap)?.href, 'http://127.0.0.1:8443/');
  assert.equal(resolveFetchProxyUrl(new URL('http://10.2.3.4/api'), {}, winSnap), null);
});

test('web_fetch production path routes HTTP and HTTPS through HTTP/CONNECT and SOCKS5 proxies', async t => {
  // 1. Plain HTTP via HTTP_PROXY
  let proxiedHttpRequestUrl = '';
  const httpProxySrv = await startServer(http.createServer((req, res) => {
    proxiedHttpRequestUrl = req.url ?? '';
    if (req.url === 'http://docs.proxied.example/redir-local') {
      res.writeHead(302, { location: 'http://127.0.0.1:8080/secret' });
      res.end();
      return;
    }
    if (req.url === 'http://docs.proxied.example/redir-meta') {
      res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' });
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end(`via-http-proxy:${req.headers.host}`);
  }));
  t.after(() => httpProxySrv.close());

  const httpProxyTools = searchTools(tmpdir(), new AbortController().signal, {
    env: { HTTP_PROXY: `http://127.0.0.1:${httpProxySrv.port}` },
  }).tools;
  const runHttpProxy = input => httpProxyTools.find(tool => tool.name === 'web_fetch').execute(input, {}, {});

  // Fragment (#section) MUST be stripped from RFC 7230 absolute-form proxy request-target.
  const httpRes = await runHttpProxy({ url: 'http://docs.proxied.example/guide?v=1#section' });
  const httpPayload = JSON.parse(httpRes.output[0].text);
  assert.equal(httpPayload.status, 200);
  assert.equal(httpPayload.text, 'via-http-proxy:docs.proxied.example');
  assert.equal(proxiedHttpRequestUrl, 'http://docs.proxied.example/guide?v=1');

  // Metadata, unauthorized loopback, and proxied redirects to localhost/metadata are blocked!
  await assert.rejects(runHttpProxy({ url: 'http://169.254.169.254/latest/meta-data/' }));
  await assert.rejects(runHttpProxy({ url: 'http://127.0.0.1:8080/secret' }), /local or private/);
  await assert.rejects(runHttpProxy({ url: 'http://docs.proxied.example/redir-local' }), /local or private/);
  await assert.rejects(runHttpProxy({ url: 'http://docs.proxied.example/redir-meta' }), /metadata/);

  // 2. HTTPS via HTTP CONNECT proxy (with system proxy fallback when env is empty!)
  const targetDomain = 'secure.proxied.example';
  const tlsCreds = generateSelfSignedCert(targetDomain);
  const httpsUpstream = await startServer(https.createServer(tlsCreds, (req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end(`via-https-connect:${req.headers.host}${req.url}`);
  }));
  t.after(() => httpsUpstream.close());

  let connectAuthority = '';
  const connectProxy = http.createServer((_req, res) => {
    res.writeHead(405);
    res.end();
  });
  connectProxy.on('connect', (req, clientSocket, head) => {
    connectAuthority = req.url ?? '';
    const upstreamSocket = net.connect(httpsUpstream.port, '127.0.0.1', () => {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstreamSocket.write(head);
      upstreamSocket.pipe(clientSocket);
      clientSocket.pipe(upstreamSocket);
    });
    upstreamSocket.on('error', () => clientSocket.destroy());
    clientSocket.on('error', () => upstreamSocket.destroy());
  });
  const connectProxySrv = await startServer(connectProxy);
  t.after(() => connectProxySrv.close());

  const sysProxyTools = searchTools(tmpdir(), new AbortController().signal, {
    env: {},
    readSystemProxy: async () => ({ httpsProxy: `http://127.0.0.1:${connectProxySrv.port}` }),
    tlsCa: tlsCreds.cert,
  }).tools;
  const runSysProxy = input => sysProxyTools.find(tool => tool.name === 'web_fetch').execute(input, {}, {});

  const httpsRes = await runSysProxy({ url: `https://${targetDomain}/hello` });
  const httpsPayload = JSON.parse(httpsRes.output[0].text);
  assert.equal(httpsPayload.status, 200);
  assert.equal(httpsPayload.text, `via-https-connect:${targetDomain}/hello`);
  assert.equal(connectAuthority, `${targetDomain}:443`);

  // Without trusting the test CA, HTTPS over CONNECT still enforces TLS verification.
  const strictTlsTools = searchTools(tmpdir(), new AbortController().signal, {
    env: { HTTPS_PROXY: `http://127.0.0.1:${connectProxySrv.port}` },
  }).tools;
  const runStrictTls = input => strictTlsTools.find(tool => tool.name === 'web_fetch').execute(input, {}, {});
  await assert.rejects(runStrictTls({ url: `https://${targetDomain}/hello` }), /certificate|self-signed/i);

  // 3. HTTP via ALL_PROXY=socks5://
  const socksUpstream = await startServer(http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end(`via-socks5:${req.headers.host}${req.url}`);
  }));
  t.after(() => socksUpstream.close());

  let socksTargetHost = '';
  const socksServer = net.createServer(client => {
    let stage = 0;
    let buf = Buffer.alloc(0);
    client.on('data', chunk => {
      buf = Buffer.concat([buf, chunk]);
      if (stage === 0 && buf.length >= 3) {
        const nMethods = buf[1];
        if (buf.length < 2 + nMethods) return;
        buf = buf.subarray(2 + nMethods);
        stage = 1;
        client.write(Buffer.from([0x05, 0x00]));
      }
      if (stage === 1 && buf.length >= 5) {
        const atyp = buf[3];
        if (atyp !== 0x03) { client.destroy(); return; }
        const hostLen = buf[4];
        if (buf.length < 5 + hostLen + 2) return;
        socksTargetHost = buf.subarray(5, 5 + hostLen).toString('utf8');
        const rest = buf.subarray(5 + hostLen + 2);
        stage = 2;
        const upstream = net.connect(socksUpstream.port, '127.0.0.1', () => {
          client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
          if (rest.length) upstream.write(rest);
          client.pipe(upstream);
          upstream.pipe(client);
        });
        upstream.on('error', () => client.destroy());
      }
    });
  });
  const socksSrv = await startServer(socksServer);
  t.after(() => socksSrv.close());

  const socksTools = searchTools(tmpdir(), new AbortController().signal, {
    env: { ALL_PROXY: `socks5://127.0.0.1:${socksSrv.port}` },
  }).tools;
  const runSocks = input => socksTools.find(tool => tool.name === 'web_fetch').execute(input, {}, {});

  const socksRes = await runSocks({ url: 'http://socks-target.example/data' });
  const socksPayload = JSON.parse(socksRes.output[0].text);
  assert.equal(socksPayload.status, 200);
  assert.equal(socksPayload.text, 'via-socks5:socks-target.example/data');
  assert.equal(socksTargetHost, 'socks-target.example');
});

test('web_fetch verifies IP-SAN TLS identity over HTTP CONNECT proxy and rejects localhost cert mismatch', async t => {
  const targetIP = '198.18.0.77';
  const validIpCreds = generateSelfSignedCert(targetIP, `IP:${targetIP}`);
  const wrongLocalhostCreds = generateSelfSignedCert('localhost', 'DNS:localhost');

  const validIpServer = await startServer(https.createServer(validIpCreds, (req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end(`ip-san-ok:${req.url}`);
  }));
  t.after(() => validIpServer.close());

  const wrongCertServer = await startServer(https.createServer(wrongLocalhostCreds, (_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('should-never-be-trusted');
  }));
  t.after(() => wrongCertServer.close());

  const makeConnectProxy = async upstreamPort => {
    const srv = http.createServer((_req, res) => {
      res.writeHead(405);
      res.end();
    });
    srv.on('connect', (_req, clientSocket, head) => {
      const upstreamSocket = net.connect(upstreamPort, '127.0.0.1', () => {
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) upstreamSocket.write(head);
        upstreamSocket.pipe(clientSocket);
        clientSocket.pipe(upstreamSocket);
      });
      upstreamSocket.on('error', () => clientSocket.destroy());
      clientSocket.on('error', () => upstreamSocket.destroy());
    });
    const started = await startServer(srv);
    t.after(() => started.close());
    return started;
  };

  // 1. Valid IP-SAN cert for 198.18.0.77 succeeds over HTTP CONNECT proxy.
  const validProxy = await makeConnectProxy(validIpServer.port);
  const validTools = searchTools(tmpdir(), new AbortController().signal, {
    env: { HTTPS_PROXY: `http://127.0.0.1:${validProxy.port}` },
    tlsCa: validIpCreds.cert,
  }).tools;
  const runValid = input => validTools.find(tool => tool.name === 'web_fetch').execute(input, {}, {});
  const okRes = await runValid({ url: `https://${targetIP}/check` });
  const okPayload = JSON.parse(okRes.output[0].text);
  assert.equal(okPayload.status, 200);
  assert.equal(okPayload.text, 'ip-san-ok:/check');

  // 2. A trusted cert valid ONLY for DNS:localhost MUST be rejected for remote IP 198.18.0.77!
  const wrongProxy = await makeConnectProxy(wrongCertServer.port);
  const wrongTools = searchTools(tmpdir(), new AbortController().signal, {
    env: { HTTPS_PROXY: `http://127.0.0.1:${wrongProxy.port}` },
    tlsCa: wrongLocalhostCreds.cert,
  }).tools;
  const runWrong = input => wrongTools.find(tool => tool.name === 'web_fetch').execute(input, {}, {});
  await assert.rejects(
    runWrong({ url: `https://${targetIP}/spoof` }),
    /ERR_TLS_CERT_ALTNAME_INVALID|IP: 198\.18\.0\.77|does not match/i,
  );
});

test('web_fetch validates and pins proxy host DNS across HTTP, CONNECT, and SOCKS5 paths', async t => {
  const httpProxySrv = await startServer(http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('pinned-proxy-ok');
  }));
  t.after(() => httpProxySrv.close());

  const dnsLookupImpl = async host => {
    if (host === 'proxy-meta-v4.example') return [{ address: '169.254.169.254', family: 4 }];
    if (host === 'proxy-meta-v6.example') return [{ address: 'fd00:ec2::254', family: 6 }];
    if (host === 'proxy-local-alias.example') return [{ address: '127.0.0.1', family: 4 }];
    return [{ address: '93.184.216.34', family: 4 }];
  };

  // Proxy hostnames resolving to metadata IPs are blocked across HTTP, HTTPS CONNECT, and SOCKS5!
  for (const tc of [
    { env: { HTTP_PROXY: 'http://proxy-meta-v4.example:8080' }, url: 'http://docs.example/a' },
    { env: { HTTPS_PROXY: 'http://proxy-meta-v4.example:8080' }, url: 'https://docs.example/a' },
    { env: { ALL_PROXY: 'socks5://proxy-meta-v6.example:1080' }, url: 'http://docs.example/a' },
  ]) {
    const tools = searchTools(tmpdir(), new AbortController().signal, {
      env: tc.env,
      dnsLookupImpl,
    }).tools;
    const run = input => tools.find(tool => tool.name === 'web_fetch').execute(input, {}, {});
    await assert.rejects(run({ url: tc.url }), /blocked metadata/i);
  }

  // Proxy hostname resolving to 127.0.0.1 pins to 127.0.0.1 and succeeds.
  const aliasTools = searchTools(tmpdir(), new AbortController().signal, {
    env: { HTTP_PROXY: `http://proxy-local-alias.example:${httpProxySrv.port}` },
    dnsLookupImpl,
  }).tools;
  const runAlias = input => aliasTools.find(tool => tool.name === 'web_fetch').execute(input, {}, {});
  const res = await runAlias({ url: 'http://docs.example/via-alias' });
  assert.equal(JSON.parse(res.output[0].text).text, 'pinned-proxy-ok');
});

test('glob and grep read hardlinked files inside workspace (D10=B) while still blocking symlinks', async t => {
  if (process.platform === 'win32') return;
  const dir = await mkdtemp(join(tmpdir(), 'harness-search-hardlink-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const original = join(dir, 'original.ts');
  const linked = join(dir, 'hardlinked.ts');
  await writeFile(original, 'export const hardlinkToken = "visible-in-grep";\n');
  await link(original, linked);
  await symlink(original, join(dir, 'sym.ts'));

  const tools = searchTools(dir, new AbortController().signal).tools;
  const run = (name, input) => tools.find(tool => tool.name === name).execute(input, {}, {});

  const globRes = await run('glob', { pattern: 'hardlinked.ts', path: 'hardlinked.ts' });
  assert.deepEqual(globRes.details.matches, ['hardlinked.ts']);

  const grepRes = await run('grep', { pattern: 'visible-in-grep', path: 'hardlinked.ts' });
  assert.equal(grepRes.details.count, 1);
  assert.match(grepRes.output[0].text, /hardlinked\.ts:1:/);

  // Symlinks remain blocked.
  await assert.rejects(run('glob', { pattern: '*', path: 'sym.ts' }), /symbolic links/);
});

function createHarnessMockServices(namespace, streamTurnImpl) {
  const documents = new Map([['harness-namespace.json', namespace]]);
  return {
    storage: {
      async readJson(key) {
        if (!documents.has(key)) throw new NimiElectronLocalAppHostError('not-found', false);
        return { value: structuredClone(documents.get(key)) };
      },
      async writeJson(key, value) {
        documents.set(key, structuredClone(value));
        return { value };
      },
      assets: {
        async write({ relativePath, mediaType, body }) {
          const chunks = [];
          for await (const chunk of body) chunks.push(Buffer.from(chunk));
          const buf = Buffer.concat(chunks);
          return { relativePath, mediaType, sizeBytes: buf.length, sha256: 'sha256:test', bytes: buf };
        },
        async stat() {
          throw new Error('Asset not found');
        },
      },
    },
    activity: {
      async put(entry) {
        return { record: entry, changed: true };
      },
    },
    integration: {
      async listCatalog() {
        return [];
      },
    },
    aiConfig: {
      async get() {
        return {
          record: { configRef: 'main', name: 'Default', revision: '1', isDefault: true },
          effectiveSelections: [{
            capabilityContract: 'text.generate',
            state: 'ready',
            verificationState: 'verified',
            capabilityProfile: {
              contextWindowTokens: 32768,
              wireDialect: 'llama.openai_chat',
              inputRoles: [],
              silentIgnoreFields: [],
              hints: {},
            },
            resource: {
              oneofKind: 'local',
              local: {
                label: 'Test Model',
                loadoutRef: 'loadout-1',
                implementation: { implementationId: 'test-1' },
                configuredFeatures: [],
              },
            },
          }],
        };
      },
    },
    ai: { text: { streamTurn: streamTurnImpl } },
  };
}

async function waitForHarnessView(harness, predicate, limit = 300) {
  let last;
  for (let i = 0; i < limit; i++) {
    const view = await harness.snapshot();
    last = view;
    if (predicate(view)) return view;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail(`Harness condition not reached: ${JSON.stringify(last)}`);
}

test('production Harness wires authorizeLocalOrPrivateFetch for approve, deny, redirect re-prompt, and hard-blocks metadata', async t => {
  const savedProxyEnv = {};
  for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy']) {
    savedProxyEnv[key] = process.env[key];
    delete process.env[key];
  }
  t.after(() => {
    for (const [key, val] of Object.entries(savedProxyEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  });

  let serverAHits = 0;
  let serverBHits = 0;
  const serverB = await startServer(http.createServer((req, res) => {
    serverBHits += 1;
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end(`server-b:${req.url}`);
  }));
  t.after(() => serverB.close());

  const serverA = await startServer(http.createServer((req, res) => {
    serverAHits += 1;
    if (req.url === '/redir-b') {
      res.writeHead(302, { location: `http://127.0.0.1:${serverB.port}/redirected-target` });
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end(`server-a:${req.url}`);
  }));
  t.after(() => serverA.close());

  const publicProxy = await startServer(http.createServer((req, res) => {
    if (req.url === 'http://public.example/redir-local') {
      res.writeHead(302, { location: `http://127.0.0.1:${serverB.port}/from-public` });
      res.end();
      return;
    }
    if (req.url === 'http://public.example/redir-meta') {
      res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' });
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end(`public-ok:${req.url}`);
  }));
  t.after(() => publicProxy.close());
  process.env.HTTP_PROXY = `http://127.0.0.1:${publicProxy.port}`;

  const namespace = randomUUID();
  const folder = join(homedir(), '.nimi-harness', namespace);
  let harness;
  t.after(async () => {
    await harness?.close();
    await rm(folder, { recursive: true, force: true });
  });

  const observedToolResults = new Map();
  const services = createHarnessMockServices(namespace, async input => {
    const lastUser = input.messages.findLastIndex(m => m.role === 'user');
    const promptText = input.messages[lastUser].text;
    const toolResults = input.messages
      .slice(lastUser + 1)
      .flatMap(m => (m.turnItems ?? []).filter(item => item.type === 'tool-result'));
    return {
      async *[Symbol.asyncIterator]() {
        if (toolResults.length === 0) {
          yield {
            type: 'tool-call',
            itemIndex: 0,
            toolCall: { id: randomUUID(), name: 'web_fetch', arguments: { url: promptText } },
          };
          yield { type: 'completed', finishReason: 'tool-calls' };
        } else {
          observedToolResults.set(promptText, toolResults[0]);
          yield { type: 'delta', itemIndex: 0, text: `DONE:${promptText}` };
          yield { type: 'completed', finishReason: 'stop' };
        }
      },
      async cancel() {},
    };
  });

  harness = await openHarness(services, new AbortController().signal);
  const initialView = await harness.snapshot();
  const sessionId = initialView.sessionId;

  // 1. Direct localhost fetch -> prompts with exact destination metadata, approve succeeds.
  const urlLocalApprove = `http://127.0.0.1:${serverA.port}/health`;
  await harness.submit(sessionId, urlLocalApprove, randomUUID());
  const localPromptView = await waitForHarnessView(harness, v => v.decisions.length === 1);
  const localDec = localPromptView.decisions[0];
  assert.equal(localDec.name, 'web_fetch');
  assert.equal(localDec.allowSessionPermitted, false);
  assert.equal(localDec.args.url, urlLocalApprove);
  assert.equal(localDec.args.hostname, '127.0.0.1');
  assert.equal(localDec.args.resolvedAddress, '127.0.0.1');
  assert.equal(localDec.args.locality, 'loopback');
  assert.equal(localDec.args.isRedirect, false);
  const localPending = await harness.pendingDecision(sessionId, localDec.id);
  assert.equal(localPending.state, 'review');
  assert.equal(localPending.remoteApprovalAllowed, false);
  assert.match(localPending.title, /localhost/i);

  await harness.decide(sessionId, localDec.id, true, undefined, false, localDec.revision);
  await waitForHarnessView(harness, v => !v.running && v.entries.some(e => e.text === `DONE:${urlLocalApprove}`));
  assert.equal(serverAHits, 1);
  assert.match(JSON.stringify(observedToolResults.get(urlLocalApprove)), /server-a:\/health/);

  // 2. Direct localhost fetch to a DIFFERENT destination re-prompts; denying blocks with 0 server hits.
  const urlLocalDeny = `http://127.0.0.1:${serverA.port}/denied-endpoint`;
  await harness.submit(sessionId, urlLocalDeny, randomUUID());
  const denyPromptView = await waitForHarnessView(harness, v => v.decisions.length === 1);
  const denyDec = denyPromptView.decisions[0];
  assert.equal(denyDec.args.url, urlLocalDeny);
  assert.equal(denyDec.args.locality, 'loopback');
  await harness.decide(sessionId, denyDec.id, false, undefined, false, denyDec.revision);
  await waitForHarnessView(harness, v => !v.running && v.entries.some(e => e.text === `DONE:${urlLocalDeny}`));
  assert.equal(serverAHits, 1, 'denied localhost request must never hit the server');

  // 3. Approved localhost URL redirecting to a DIFFERENT localhost destination MUST re-prompt live!
  const urlRedirB = `http://127.0.0.1:${serverA.port}/redir-b`;
  await harness.submit(sessionId, urlRedirB, randomUUID());
  const redirHop1View = await waitForHarnessView(harness, v => v.decisions.length === 1);
  const redirHop1Dec = redirHop1View.decisions[0];
  assert.equal(redirHop1Dec.args.url, urlRedirB);
  assert.equal(redirHop1Dec.args.isRedirect, false);
  await harness.decide(sessionId, redirHop1Dec.id, true, undefined, false, redirHop1Dec.revision);

  const redirHop2View = await waitForHarnessView(
    harness,
    v => v.decisions.length === 1 && v.decisions[0].id !== redirHop1Dec.id,
  );
  const redirHop2Dec = redirHop2View.decisions[0];
  assert.equal(redirHop2Dec.name, 'web_fetch');
  assert.equal(redirHop2Dec.allowSessionPermitted, false);
  assert.equal(redirHop2Dec.args.url, `http://127.0.0.1:${serverB.port}/redirected-target`);
  assert.equal(redirHop2Dec.args.hostname, '127.0.0.1');
  assert.equal(redirHop2Dec.args.resolvedAddress, '127.0.0.1');
  assert.equal(redirHop2Dec.args.locality, 'loopback');
  assert.equal(redirHop2Dec.args.isRedirect, true);
  assert.notEqual(redirHop2Dec.revision, redirHop1Dec.revision);

  // Stale revision from hop 1 MUST be rejected by revision CAS!
  await assert.rejects(
    harness.decide(sessionId, redirHop2Dec.id, true, undefined, false, redirHop1Dec.revision),
    /changed before your decision/i,
  );
  const redirPending = await harness.pendingDecision(sessionId, redirHop2Dec.id);
  assert.equal(redirPending.state, 'review');
  assert.equal(redirPending.remoteApprovalAllowed, false);
  assert.match(redirPending.title, /redirect to localhost/i);

  const redirProgressRaw = await harness.readProgress(sessionId, '', new AbortController().signal);
  const redirProgress = JSON.parse(redirProgressRaw);
  assert.equal(redirProgress.stage, 'waiting');
  assert.equal(redirProgress.activeTool, 'web_fetch');
  assert.equal(redirProgress.hasPendingDecision, true);
  assert.equal(redirProgressRaw.includes('redirected-target'), false);

  // Approving the redirect decision completes the fetch against Server B.
  await harness.decide(sessionId, redirHop2Dec.id, true, undefined, false, redirHop2Dec.revision);
  await waitForHarnessView(harness, v => !v.running && v.entries.some(e => e.text === `DONE:${urlRedirB}`));
  assert.equal(serverBHits, 1);
  assert.match(JSON.stringify(observedToolResults.get(urlRedirB)), /server-b:\/redirected-target/);

  // 4. Public URL redirecting to localhost -> live re-prompt; DENY blocks Server B!
  const urlPublicRedirLocal = 'http://public.example/redir-local';
  await harness.submit(sessionId, urlPublicRedirLocal, randomUUID());
  const pubHop1View = await waitForHarnessView(harness, v => v.decisions.length === 1);
  const pubHop1Dec = pubHop1View.decisions[0];
  assert.equal(pubHop1Dec.args.url, urlPublicRedirLocal);
  assert.equal(pubHop1Dec.args.locality, undefined);
  await harness.decide(sessionId, pubHop1Dec.id, true, undefined, false, pubHop1Dec.revision);

  const pubHop2View = await waitForHarnessView(
    harness,
    v => v.decisions.length === 1 && v.decisions[0].id !== pubHop1Dec.id,
  );
  const pubHop2Dec = pubHop2View.decisions[0];
  assert.equal(pubHop2Dec.args.url, `http://127.0.0.1:${serverB.port}/from-public`);
  assert.equal(pubHop2Dec.args.locality, 'loopback');
  assert.equal(pubHop2Dec.args.isRedirect, true);
  // Deny the redirect -> Server B must NOT be hit!
  await harness.decide(sessionId, pubHop2Dec.id, false, undefined, false, pubHop2Dec.revision);
  await waitForHarnessView(harness, v => !v.running && v.entries.some(e => e.text === `DONE:${urlPublicRedirLocal}`));
  assert.equal(serverBHits, 1, 'denied redirect to localhost must not hit Server B');
  assert.match(JSON.stringify(observedToolResults.get(urlPublicRedirLocal)), /explicit user approval/i);

  // 5. Private LAN destination -> surfaces private-lan locality and honors deny.
  const urlPrivateLan = 'http://192.168.1.20:8188/api/status';
  await harness.submit(sessionId, urlPrivateLan, randomUUID());
  const lanView = await waitForHarnessView(harness, v => v.decisions.length === 1);
  const lanDec = lanView.decisions[0];
  assert.equal(lanDec.args.url, urlPrivateLan);
  assert.equal(lanDec.args.hostname, '192.168.1.20');
  assert.equal(lanDec.args.resolvedAddress, '192.168.1.20');
  assert.equal(lanDec.args.locality, 'private-lan');
  assert.equal(lanDec.args.isRedirect, false);
  const lanPending = await harness.pendingDecision(sessionId, lanDec.id);
  assert.equal(lanPending.state, 'review');
  assert.equal(lanPending.remoteApprovalAllowed, false);
  assert.match(lanPending.title, /private network/i);
  await harness.decide(sessionId, lanDec.id, false, undefined, false, lanDec.revision);
  await waitForHarnessView(harness, v => !v.running && v.entries.some(e => e.text === `DONE:${urlPrivateLan}`));

  // 6. Cloud metadata endpoints are unconditionally blocked with ZERO user prompts!
  for (const blockedMetaUrl of [
    'http://169.254.169.254/latest/meta-data/',
    'http://[fd00:ec2::254]/latest/meta-data/',
    'http://[fe80::1]/status',
    'http://metadata.google.internal/computeMetadata/v1/',
  ]) {
    await harness.submit(sessionId, blockedMetaUrl, randomUUID());
    const doneView = await waitForHarnessView(harness, v => !v.running && v.entries.some(e => e.text === `DONE:${blockedMetaUrl}`));
    assert.equal(doneView.decisions.length, 0, `metadata URL ${blockedMetaUrl} must never prompt`);
    assert.match(JSON.stringify(observedToolResults.get(blockedMetaUrl)), /metadata/i);
  }

  // 7. Public URL redirecting to cloud metadata -> blocked immediately with ZERO live re-prompt!
  const urlPublicRedirMeta = 'http://public.example/redir-meta';
  await harness.submit(sessionId, urlPublicRedirMeta, randomUUID());
  const metaHop1View = await waitForHarnessView(harness, v => v.decisions.length === 1);
  const metaHop1Dec = metaHop1View.decisions[0];
  await harness.decide(sessionId, metaHop1Dec.id, true, undefined, false, metaHop1Dec.revision);
  const metaDoneView = await waitForHarnessView(harness, v => !v.running && v.entries.some(e => e.text === `DONE:${urlPublicRedirMeta}`));
  assert.equal(metaDoneView.decisions.length, 0, 'redirect to cloud metadata must never prompt');
  assert.match(JSON.stringify(observedToolResults.get(urlPublicRedirMeta)), /metadata/i);
});
