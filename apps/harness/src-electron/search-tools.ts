import type { NimiElectronHarnessSecurityHost } from '@nimiplatform/kit/shell/electron/main';
import { execFile } from 'node:child_process';
import { lookup as dnsLookup } from 'node:dns/promises';
import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import * as http from 'node:http';
import * as https from 'node:https';
import * as net from 'node:net';
import { isIP } from 'node:net';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import * as tls from 'node:tls';
import { promisify } from 'node:util';
import { defineExtension, defineTool } from '@earendil-works/pi-durable';
import { bool, int, obj, opt, str } from '@earendil-works/pi-schema';
import { textPreview } from './text-preview.js';
import { isSensitivePath, validateRawWorkspacePathInput } from './security-policy.js';

const execFileAsync = promisify(execFile);

const MAX_WALK_ENTRIES = 20_000;
const MAX_GREP_FILES = 5_000;
const MAX_GREP_FILE_BYTES = 2 * 1024 * 1024;
const MAX_GREP_OUTPUT_BYTES = 48 * 1024;
const MAX_LINE_EXCERPT = 300;
const DEFAULT_FETCH_BYTES = 128 * 1024;
const MAX_FETCH_BYTES = 512 * 1024;
const DEFAULT_FETCH_TIMEOUT_MS = 15_000;
const MAX_FETCH_TIMEOUT_MS = 30_000;

function isIgnoredDirectory(name: string): boolean {
  return name === '.git' || name === 'node_modules' || name === 'dist' || name.startsWith('dist-');
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Convert a glob pattern (*, **, ?, {a,b}, [abc]) into a bounded RegExp over POSIX relative paths. */
export function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  let regex = '^';
  let i = 0;
  while (i < normalized.length) {
    const ch = normalized[i];
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          regex += '(?:.*/)?';
          i += 3;
        } else {
          regex += '.*';
          i += 2;
        }
      } else {
        regex += '[^/]*';
        i += 1;
      }
    } else if (ch === '?') {
      regex += '[^/]';
      i += 1;
    } else if (ch === '{') {
      const close = normalized.indexOf('}', i + 1);
      if (close > i + 1 && !normalized.slice(i + 1, close).includes('{')) {
        const parts = normalized.slice(i + 1, close).split(',').map(escapeRegex);
        regex += `(?:${parts.join('|')})`;
        i = close + 1;
      } else {
        regex += '\\{';
        i += 1;
      }
    } else if (ch === '[') {
      const close = normalized.indexOf(']', i + 1);
      if (close > i + 1) {
        const body = normalized.slice(i + 1, close).replace(/^!/, '^');
        regex += `[${body}]`;
        i = close + 1;
      } else {
        regex += '\\[';
        i += 1;
      }
    } else {
      regex += escapeRegex(ch);
      i += 1;
    }
  }
  regex += '$';
  return new RegExp(regex);
}

async function resolveWorkspaceTarget(workspace: string, subPath?: string): Promise<{ root: string; target: string; isFile: boolean }> {
  const root = await realpath(workspace);
  if (!subPath || subPath === '.' || subPath === './') {
    return { root, target: root, isFile: false };
  }
  validateRawWorkspacePathInput(subPath);
  if (isAbsolute(subPath) || subPath.includes('\\') || /[\x00-\x1f]/u.test(subPath)) {
    throw new Error('Choose a relative path inside the session workspace.');
  }
  const candidate = resolve(root, subPath);
  const rootPrefix = root.endsWith(sep) ? root : root + sep;
  if (candidate !== root && !candidate.startsWith(rootPrefix)) {
    throw new Error('Search path must stay inside the session workspace.');
  }
  const relPosix = toPosixRelative(root, candidate);
  if (isSensitivePath(relPosix, root)) {
    throw new Error(`Access to sensitive path "${relPosix}" is blocked by Harness security policy.`);
  }
  // Walk every intermediate segment with lstat to reject symlinks anywhere in the path.
  let probe = root;
  for (const seg of relPosix.split('/').filter(Boolean)) {
    probe = join(probe, seg);
    const segInfo = await lstat(probe);
    if (segInfo.isSymbolicLink()) {
      throw new Error('Search path must not traverse symbolic links.');
    }
  }
  const info = await lstat(candidate);
  if (info.isSymbolicLink()) {
    throw new Error('Search path must not traverse symbolic links.');
  }
  const real = await realpath(candidate);
  if (real !== root && !real.startsWith(rootPrefix)) {
    throw new Error('Search path must stay inside the session workspace.');
  }
  const realRelPosix = toPosixRelative(root, real);
  if (isSensitivePath(realRelPosix, root)) {
    throw new Error(`Access to sensitive path "${realRelPosix}" is blocked by Harness security policy.`);
  }
  return { root, target: real, isFile: info.isFile() };
}

function toPosixRelative(root: string, filePath: string): string {
  return relative(root, filePath).split(sep).join('/');
}

function expandIpv6Groups(raw: string): number[] | null {
  const clean = raw.toLowerCase().replace(/^\[|\]$/g, '').split('%')[0] ?? '';
  if (!clean.includes(':')) return null;
  let normalized = clean;
  const v4Tail = /:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(normalized);
  if (v4Tail) {
    const octets = [Number(v4Tail[1]), Number(v4Tail[2]), Number(v4Tail[3]), Number(v4Tail[4])];
    if (octets.some(o => o > 255)) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = normalized.slice(0, v4Tail.index + 1) + `${hi}:${lo}`;
  }
  const halves = normalized.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0;
  if (missing < 0 || (halves.length === 1 && left.length !== 8)) return null;
  const parts = [...left, ...Array<string>(missing).fill('0'), ...right];
  if (parts.length !== 8) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
    nums.push(parseInt(part, 16));
  }
  return nums;
}

export type FetchAddressClassification = 'allowed' | 'loopback' | 'private-lan' | 'blocked';

export type LocalPrivateFetchAuthorizationRequest = {
  url: string;
  hostname: string;
  resolvedAddress?: string;
  category: 'loopback' | 'private-lan';
  isRedirect: boolean;
};

export type WebFetchDestinationPreview = {
  url: string;
  hostname: string;
  resolvedAddress?: string;
  classification: FetchAddressClassification;
};

export function inspectWebFetchUrl(rawUrl: string): WebFetchDestinationPreview | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  const hostname = parsed.hostname;
  const bareHost = hostname.replace(/^\[|\]$/g, '');
  const classification = classifyFetchHost(hostname);
  return {
    url: parsed.toString(),
    hostname,
    ...(isIP(bareHost) ? { resolvedAddress: bareHost } : {}),
    classification,
  };
}

export type SystemProxyConfig = {
  httpProxy?: string;
  httpsProxy?: string;
  socksProxy?: string;
  exceptions?: string[];
  excludeSimple?: boolean;
};

const SYSTEM_PROXY_CACHE_TTL_MS = 15_000;
const SYSTEM_PROXY_TIMEOUT_MS = 1_500;

function isBlockedMetadataHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!lower) return false;
  return lower === 'metadata.google.internal'
    || lower.endsWith('.metadata.google.internal')
    || lower === 'metadata.goog'
    || lower.endsWith('.metadata.goog')
    || lower === 'instance-data.ec2.internal'
    || lower.endsWith('.instance-data.ec2.internal');
}

export function classifyFetchIP(ip: string): FetchAddressClassification {
  const lower = ip.toLowerCase().replace(/^\[|\]$/g, '').split('%')[0] ?? '';
  if (!lower) return 'blocked';
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(lower);
  if (ipv4) {
    const [a, b, c, d] = [Number(ipv4[1]), Number(ipv4[2]), Number(ipv4[3]), Number(ipv4[4])];
    if (a > 255 || b > 255 || c > 255 || d > 255) return 'blocked';
    if (a === 0) return 'blocked'; // Unspecified / this-network
    if (a === 169 && b === 254) return 'blocked'; // Link-local / cloud metadata (169.254.169.254)
    if (a === 192 && b === 0 && c === 0) return 'blocked'; // IETF protocol assignments
    if (a >= 224) return 'blocked'; // Multicast / reserved / broadcast
    if (a === 127) return 'loopback';
    if (a === 10) return 'private-lan';
    if (a === 172 && b >= 16 && b <= 31) return 'private-lan';
    if (a === 192 && b === 168) return 'private-lan';
    // RFC 6598 CGNAT / Tailscale (100.64.0.0/10) and Clash/Surge Fake-IP (198.18.0.0/15) are allowed.
    return 'allowed';
  }
  const g = expandIpv6Groups(lower);
  if (g) {
    const isAllZeroPrefix = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0;
    // Unspecified (::), Loopback (::1), IPv4-compatible (::/96)
    if (isAllZeroPrefix && g[5] === 0) {
      if (g[6] === 0 && g[7] === 0) return 'blocked';
      if (g[6] === 0 && g[7] === 1) return 'loopback';
      const v4 = `${(g[6] >> 8) & 255}.${g[6] & 255}.${(g[7] >> 8) & 255}.${g[7] & 255}`;
      return classifyFetchIP(v4);
    }
    // IPv4-mapped (::ffff:0:0/96)
    if (isAllZeroPrefix && g[5] === 0xffff) {
      const v4 = `${(g[6] >> 8) & 255}.${g[6] & 255}.${(g[7] >> 8) & 255}.${g[7] & 255}`;
      return classifyFetchIP(v4);
    }
    // IPv4-translated (::ffff:0:0:0/96, RFC 2765)
    if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0xffff && g[5] === 0) {
      const v4 = `${(g[6] >> 8) & 255}.${g[6] & 255}.${(g[7] >> 8) & 255}.${g[7] & 255}`;
      return classifyFetchIP(v4);
    }
    // NAT64 local-use (64:ff9b:1::/48, RFC 8215)
    if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0x0001) {
      return 'private-lan';
    }
    // NAT64 well-known (64:ff9b::/96, RFC 6052) embeds IPv4 in the final 32 bits.
    if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
      const v4 = `${(g[6] >> 8) & 255}.${g[6] & 255}.${(g[7] >> 8) & 255}.${g[7] & 255}`;
      return classifyFetchIP(v4);
    }
    // 6to4 (2002::/16) embeds IPv4 in groups 1 & 2
    if (g[0] === 0x2002) {
      const v4 = `${(g[1] >> 8) & 255}.${g[1] & 255}.${(g[2] >> 8) & 255}.${g[2] & 255}`;
      return classifyFetchIP(v4);
    }
    // Teredo (2001:0000::/32)
    if (g[0] === 0x2001 && g[1] === 0x0000) return 'blocked';
    // AWS EC2 IPv6 IMDS (fd00:ec2::254) is unconditionally blocked (checked before general ULA).
    if (g[0] === 0xfd00 && g[1] === 0x0ec2 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0 && g[6] === 0 && g[7] === 0x0254) {
      return 'blocked';
    }
    // Link-local (fe80::/10) and Multicast (ff00::/8)
    if ((g[0] & 0xffc0) === 0xfe80) return 'blocked';
    if ((g[0] & 0xff00) === 0xff00) return 'blocked';
    // IPv6 ULA (fc00::/7) requires explicit private-LAN approval.
    if ((g[0] & 0xfe00) === 0xfc00) return 'private-lan';
    return 'allowed';
  }
  return 'blocked';
}

export function classifyFetchHost(hostname: string): FetchAddressClassification {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!lower) return 'blocked';
  if (isBlockedMetadataHost(lower)) return 'blocked';
  if (isIP(lower)) {
    return classifyFetchIP(lower);
  }
  // Reject non-dotted integer / hex / octal IPv4 obfuscations (e.g. 2130706433, 0x7f000001).
  if (/^(?:0x[0-9a-f]+|0[0-7]+|\d+)$/i.test(lower)) {
    return 'blocked';
  }
  if (lower === 'localhost' || lower.endsWith('.localhost')) {
    return 'loopback';
  }
  if (lower.endsWith('.local') || lower.endsWith('.internal')) {
    return 'private-lan';
  }
  return 'allowed';
}

function ipv4ToUint32(ip: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return null;
  const octets = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if (octets.some(o => o > 255)) return null;
  return (((octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3]) >>> 0);
}

function matchFlexibleIpv4Cidr(ip: string, cidr: string): boolean {
  const ipNum = ipv4ToUint32(ip);
  if (ipNum === null) return false;
  const parts = cidr.split('/');
  if (parts.length !== 2) return false;
  const bits = Number(parts[1]);
  if (!Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  const octets = parts[0].split('.');
  if (octets.length < 1 || octets.length > 4) return false;
  while (octets.length < 4) octets.push('0');
  const netNum = ipv4ToUint32(octets.join('.'));
  if (netNum === null) return false;
  if (bits === 0) return true;
  const mask = (0xffffffff << (32 - bits)) >>> 0;
  return (ipNum & mask) === (netNum & mask);
}

function matchProxyBypass(target: URL, entries: readonly string[], excludeSimple: boolean): boolean {
  const host = target.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return false;
  const port = target.port || (target.protocol === 'https:' ? '443' : '80');
  const ipVer = isIP(host);
  if (excludeSimple && ipVer === 0 && !host.includes('.')) return true;

  for (const raw of entries) {
    const entry = raw.trim().toLowerCase();
    if (!entry) continue;
    if (entry === '*') return true;
    if (entry === '<local>') {
      if (ipVer === 0 && !host.includes('.')) return true;
      continue;
    }
    if (entry.includes('/')) {
      if (ipVer === 4 && matchFlexibleIpv4Cidr(host, entry)) return true;
      continue;
    }
    if (entry.endsWith('.*')) {
      if (ipVer === 4 && host.startsWith(entry.slice(0, -1))) return true;
      continue;
    }
    let entryHost = entry;
    let entryPort = '';
    if (entry.startsWith('[')) {
      const m = /^\[([^\]]+)\](?::(\d+))?$/.exec(entry);
      if (m) {
        entryHost = m[1];
        entryPort = m[2] ?? '';
      }
    } else if (entry.split(':').length === 2) {
      const idx = entry.indexOf(':');
      entryHost = entry.slice(0, idx);
      entryPort = entry.slice(idx + 1);
    }
    if (entryPort && entryPort !== port) continue;
    if (entryHost.startsWith('*.')) {
      if (host.endsWith(entryHost.slice(1))) return true;
      continue;
    }
    if (entryHost.startsWith('.')) {
      if (host.endsWith(entryHost)) return true;
      continue;
    }
    if (host === entryHost || host.endsWith('.' + entryHost)) return true;
  }
  return false;
}

export function parseScutilProxyOutput(output: string): SystemProxyConfig {
  let httpEnable = false;
  let httpsEnable = false;
  let socksEnable = false;
  let httpHost = '';
  let httpPort = '';
  let httpsHost = '';
  let httpsPort = '';
  let socksHost = '';
  let socksPort = '';
  let excludeSimple = false;
  const exceptions: string[] = [];
  let inExceptions = false;

  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (inExceptions) {
      if (line === '}') {
        inExceptions = false;
        continue;
      }
      const colon = line.indexOf(':');
      if (colon >= 0) {
        const val = line.slice(colon + 1).trim();
        if (val) {
          if (val.toLowerCase() === '<local>') excludeSimple = true;
          exceptions.push(val);
        }
      }
      continue;
    }
    if (line.startsWith('ExceptionsList') && line.includes('<array>')) {
      inExceptions = true;
      continue;
    }
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim();
    const val = line.slice(colon + 1).trim();
    switch (key) {
      case 'HTTPEnable': httpEnable = val === '1'; break;
      case 'HTTPProxy': httpHost = val; break;
      case 'HTTPPort': httpPort = val; break;
      case 'HTTPSEnable': httpsEnable = val === '1'; break;
      case 'HTTPSProxy': httpsHost = val; break;
      case 'HTTPSPort': httpsPort = val; break;
      case 'SOCKSEnable': socksEnable = val === '1'; break;
      case 'SOCKSProxy': socksHost = val; break;
      case 'SOCKSPort': socksPort = val; break;
      case 'ExcludeSimpleHostnames': if (val === '1') excludeSimple = true; break;
    }
  }

  const fmt = (scheme: string, host: string, port: string) => {
    if (host.includes('://')) return host;
    const bare = host.replace(/^\[|\]$/g, '');
    const bracketed = bare.includes(':') ? `[${bare}]` : bare;
    return port ? `${scheme}://${bracketed}:${port}` : `${scheme}://${bracketed}`;
  };

  return {
    ...(httpEnable && httpHost ? { httpProxy: fmt('http', httpHost, httpPort) } : {}),
    ...(httpsEnable && httpsHost ? { httpsProxy: fmt('http', httpsHost, httpsPort) } : {}),
    ...(socksEnable && socksHost ? { socksProxy: fmt('socks5', socksHost, socksPort) } : {}),
    exceptions,
    excludeSimple,
  };
}

export function parseWindowsProxySettings(proxyServer: string, proxyOverride = ''): SystemProxyConfig {
  let httpProxy: string | undefined;
  let httpsProxy: string | undefined;
  let socksProxy: string | undefined;
  const ensureScheme = (scheme: string, value: string) => (value.includes('://') ? value : `${scheme}://${value}`);

  for (const raw of proxyServer.split(/[;\s]+/)) {
    const entry = raw.trim();
    if (!entry) continue;
    const eq = entry.indexOf('=');
    if (eq >= 0) {
      const k = entry.slice(0, eq).trim().toLowerCase();
      const v = entry.slice(eq + 1).trim();
      if (!v) continue;
      if (k === 'http') httpProxy = ensureScheme('http', v);
      else if (k === 'https') httpsProxy = ensureScheme('http', v);
      else if (k === 'socks' || k === 'socks5' || k === 'socks5h') socksProxy = ensureScheme('socks5', v);
    } else {
      const normalized = ensureScheme('http', entry);
      httpProxy ??= normalized;
      httpsProxy ??= normalized;
    }
  }

  const exceptions: string[] = [];
  let excludeSimple = false;
  for (const raw of proxyOverride.split(/[;,\s]+/)) {
    const item = raw.trim();
    if (!item) continue;
    if (item.toLowerCase() === '<local>') excludeSimple = true;
    exceptions.push(item);
  }
  return { httpProxy, httpsProxy, socksProxy, exceptions, excludeSimple };
}

async function readOsSystemProxy(): Promise<SystemProxyConfig | null> {
  if (process.platform === 'darwin') {
    try {
      const { stdout } = await execFileAsync('/usr/sbin/scutil', ['--proxy'], { timeout: SYSTEM_PROXY_TIMEOUT_MS });
      return parseScutilProxyOutput(stdout);
    } catch {
      return null;
    }
  }
  if (process.platform === 'win32') {
    try {
      const { stdout } = await execFileAsync(
        'reg',
        ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],
        { timeout: SYSTEM_PROXY_TIMEOUT_MS },
      );
      const enableMatch = /ProxyEnable\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(stdout);
      const serverMatch = /ProxyServer\s+REG_SZ\s+(.+)/i.exec(stdout);
      const overrideMatch = /ProxyOverride\s+REG_SZ\s+(.+)/i.exec(stdout);
      if (enableMatch && parseInt(enableMatch[1], 16) !== 0 && serverMatch?.[1]?.trim()) {
        return parseWindowsProxySettings(serverMatch[1].trim(), overrideMatch?.[1]?.trim() ?? '');
      }
    } catch {
      // Fall through to WinHTTP check.
    }
    try {
      const { stdout } = await execFileAsync('netsh', ['winhttp', 'show', 'proxy'], { timeout: SYSTEM_PROXY_TIMEOUT_MS });
      const serverMatch = /Proxy Server\(s\)\s*:\s*(.+)/i.exec(stdout);
      const bypassMatch = /Bypass List\s*:\s*(.+)/i.exec(stdout);
      const server = serverMatch?.[1]?.trim();
      const bypass = bypassMatch?.[1]?.trim();
      if (server && !server.toLowerCase().includes('(none)')) {
        return parseWindowsProxySettings(server, bypass && !bypass.toLowerCase().includes('(none)') ? bypass : '');
      }
    } catch {
      return null;
    }
  }
  return null;
}

function parseAndValidateProxyUrl(raw: string): URL {
  const trimmed = raw.trim();
  const normalized = trimmed.includes('://') ? trimmed : `http://${trimmed}`;
  let proxyUrl: URL;
  try {
    proxyUrl = new URL(normalized);
  } catch {
    throw new Error(`Invalid proxy URL "${raw}".`);
  }
  if (
    proxyUrl.protocol !== 'http:'
    && proxyUrl.protocol !== 'https:'
    && proxyUrl.protocol !== 'socks5:'
    && proxyUrl.protocol !== 'socks5h:'
  ) {
    throw new Error(`Unsupported proxy protocol "${proxyUrl.protocol}".`);
  }
  const proxyHost = proxyUrl.hostname.replace(/^\[|\]$/g, '');
  if (!proxyHost || classifyFetchHost(proxyHost) === 'blocked') {
    throw new Error('Proxy address targets a blocked metadata or disallowed network address.');
  }
  return proxyUrl;
}

export function resolveFetchProxyUrl(
  target: URL,
  env: Readonly<Record<string, string | undefined>>,
  systemProxy?: SystemProxyConfig | null,
): URL | null {
  const hostClass = classifyFetchHost(target.hostname);
  // Never proxy blocked metadata targets or loopback targets.
  if (hostClass === 'blocked' || hostClass === 'loopback') {
    return null;
  }

  const pickEnv = (upper: string, lower: string) => {
    const u = env[upper]?.trim();
    if (u) return u;
    const l = env[lower]?.trim();
    return l || '';
  };

  const noProxy = pickEnv('NO_PROXY', 'no_proxy');
  if (noProxy) {
    const noProxyEntries = noProxy.split(',').map(s => s.trim()).filter(Boolean);
    if (matchProxyBypass(target, noProxyEntries, false)) {
      return null;
    }
  }

  const envHttp = pickEnv('HTTP_PROXY', 'http_proxy');
  const envHttps = pickEnv('HTTPS_PROXY', 'https_proxy');
  const envAll = pickEnv('ALL_PROXY', 'all_proxy');
  const envCandidate = target.protocol === 'https:'
    ? (envHttps || envAll)
    : (envHttp || envAll);
  if (envCandidate) {
    return parseAndValidateProxyUrl(envCandidate);
  }

  if (systemProxy) {
    if (matchProxyBypass(target, systemProxy.exceptions ?? [], Boolean(systemProxy.excludeSimple))) {
      return null;
    }
    const sysCandidate = target.protocol === 'https:'
      ? (systemProxy.httpsProxy || systemProxy.socksProxy)
      : (systemProxy.httpProxy || systemProxy.socksProxy);
    if (sysCandidate) {
      return parseAndValidateProxyUrl(sysCandidate);
    }
  }
  return null;
}

type PinnedTarget = { address: string; family: 4 | 6 };
type DnsLookupFn = (hostname: string) => Promise<readonly { address: string; family: number }[]>;

type FetchPolicyContext = {
  allowLoopbackFetch: boolean;
  allowPrivateNetworkFetch: boolean;
  authorizeLocalOrPrivateFetch?: (
    request: LocalPrivateFetchAuthorizationRequest,
    signal: AbortSignal,
  ) => Promise<boolean> | boolean;
  isRedirect: boolean;
  signal: AbortSignal;
};

async function enforceClassificationPolicy(
  classification: FetchAddressClassification,
  parsed: URL,
  resolvedAddress: string | undefined,
  policy: FetchPolicyContext,
): Promise<void> {
  if (classification === 'allowed') return;
  if (classification === 'blocked') {
    throw new Error('Fetching cloud metadata or disallowed link-local/reserved addresses is blocked (local or private metadata protection).');
  }
  if (!policy.isRedirect) {
    if (classification === 'loopback' && policy.allowLoopbackFetch) return;
    if (classification === 'private-lan' && policy.allowPrivateNetworkFetch) return;
  }
  if (policy.authorizeLocalOrPrivateFetch) {
    const approved = await policy.authorizeLocalOrPrivateFetch(
      {
        url: parsed.toString(),
        hostname: parsed.hostname,
        ...(resolvedAddress ? { resolvedAddress } : {}),
        category: classification,
        isRedirect: policy.isRedirect,
      },
      policy.signal,
    );
    if (approved) return;
    throw new Error('Fetching local or private network addresses requires explicit user approval.');
  }
  throw new Error('Fetching local or private network addresses is blocked without explicit authorization.');
}

function validateFetchUrlSyntaxAndBlocked(
  parsed: URL,
): { hostClass: FetchAddressClassification; bareHost: string; literalIP?: string } {
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// URLs are supported.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('URLs with embedded credentials are not allowed.');
  }
  const hostClass = classifyFetchHost(parsed.hostname);
  if (hostClass === 'blocked') {
    throw new Error('Fetching cloud metadata or disallowed link-local/reserved addresses is blocked (local or private metadata protection).');
  }
  const bareHost = parsed.hostname.replace(/^\[|\]$/g, '');
  const literalIP = isIP(bareHost) ? bareHost : undefined;
  return { hostClass, bareHost, literalIP };
}

async function resolvePinnedFetchTarget(
  parsed: URL,
  policy: FetchPolicyContext,
  dnsLookupFn?: DnsLookupFn | null,
): Promise<PinnedTarget> {
  const { hostClass, bareHost, literalIP } = validateFetchUrlSyntaxAndBlocked(parsed);
  const ipVer = isIP(bareHost);
  if (ipVer === 4 || ipVer === 6) {
    await enforceClassificationPolicy(hostClass, parsed, literalIP, policy);
    return { address: bareHost, family: ipVer };
  }
  if (dnsLookupFn === null) {
    // Only reachable when a unit test supplies a mock fetchImpl without a mock DNS resolver.
    await enforceClassificationPolicy(hostClass, parsed, undefined, policy);
    return { address: bareHost, family: 4 };
  }
  // Reject unauthorized local/private hostnames before issuing DNS queries so
  // callers without authorization cannot probe internal DNS names.
  const canAuthorizeHostClass = policy.authorizeLocalOrPrivateFetch !== undefined
    || (!policy.isRedirect && (
      (hostClass === 'loopback' && policy.allowLoopbackFetch)
      || (hostClass === 'private-lan' && policy.allowPrivateNetworkFetch)
    ));
  if ((hostClass === 'loopback' || hostClass === 'private-lan') && !canAuthorizeHostClass) {
    await enforceClassificationPolicy(hostClass, parsed, undefined, policy);
  }

  const lookup = dnsLookupFn ?? ((host: string) => dnsLookup(host, { all: true }));
  const records = await lookup(bareHost).catch(() => {
    throw new Error(`Unable to resolve host "${parsed.hostname}".`);
  });
  if (!records.length) {
    throw new Error(`Unable to resolve host "${parsed.hostname}".`);
  }
  const classified = records.map(rec => ({ rec, ipClass: classifyFetchIP(rec.address) }));
  // Unconditionally block metadata / link-local / reserved IPs before any prompt.
  if (classified.some(item => item.ipClass === 'blocked')) {
    throw new Error('Fetching cloud metadata or disallowed link-local/reserved addresses is blocked (local or private metadata protection).');
  }
  const requiredChecks: { classification: 'loopback' | 'private-lan'; resolvedAddress: string }[] = [];
  const seenCategories = new Set<'loopback' | 'private-lan'>();
  for (const item of classified) {
    if ((item.ipClass === 'loopback' || item.ipClass === 'private-lan') && !seenCategories.has(item.ipClass)) {
      seenCategories.add(item.ipClass);
      requiredChecks.push({ classification: item.ipClass, resolvedAddress: item.rec.address });
    }
  }
  if (requiredChecks.length === 0 && (hostClass === 'loopback' || hostClass === 'private-lan')) {
    requiredChecks.push({ classification: hostClass, resolvedAddress: classified[0].rec.address });
  }
  for (const check of requiredChecks) {
    await enforceClassificationPolicy(check.classification, parsed, check.resolvedAddress, policy);
  }
  const first = classified[0].rec;
  return { address: first.address, family: first.family === 6 ? 6 : 4 };
}

type PinnedHttpResponse = {
  status: number;
  headers: Record<string, string | undefined>;
  body: Buffer;
  truncatedByBytes: boolean;
  url: string;
};

function collectIncomingMessage(
  res: http.IncomingMessage,
  requestUrl: string,
  byteLimit: number,
  cleanup: () => void,
  resolvePromise: (value: PinnedHttpResponse) => void,
  rejectPromise: (reason: unknown) => void,
): void {
  const status = res.statusCode ?? 0;
  const headers: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(res.headers)) {
    headers[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : v;
  }
  // On redirect, drain immediately and return status + Location without buffering body.
  if (status >= 300 && status < 400) {
    res.resume();
    cleanup();
    resolvePromise({ status, headers, body: Buffer.alloc(0), truncatedByBytes: false, url: requestUrl });
    return;
  }
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  let truncatedByBytes = false;
  let ended = false;
  let settled = false;
  const finish = () => {
    if (settled) return;
    settled = true;
    cleanup();
    resolvePromise({
      status,
      headers,
      body: Buffer.concat(chunks),
      truncatedByBytes,
      url: requestUrl,
    });
  };
  res.on('data', (chunk: Buffer) => {
    if (settled) return;
    const remaining = byteLimit - totalBytes;
    if (chunk.byteLength > remaining) {
      if (remaining > 0) chunks.push(chunk.subarray(0, remaining));
      totalBytes += Math.max(0, remaining);
      truncatedByBytes = true;
      res.destroy();
      finish();
      return;
    }
    chunks.push(chunk);
    totalBytes += chunk.byteLength;
  });
  res.on('end', () => {
    ended = true;
    finish();
  });
  res.on('close', () => {
    if (settled) return;
    if (ended || truncatedByBytes || res.complete) {
      finish();
      return;
    }
    settled = true;
    cleanup();
    rejectPromise(new Error('HTTP response connection closed before body completed.'));
  });
  res.on('error', err => {
    if (settled) return;
    settled = true;
    cleanup();
    rejectPromise(err);
  });
}

function buildProxyAuthorizationHeader(proxyUrl: URL): string | undefined {
  if (!proxyUrl.username && !proxyUrl.password) return undefined;
  const creds = `${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`;
  return `Basic ${Buffer.from(creds, 'utf8').toString('base64')}`;
}

async function resolvePinnedProxyTarget(
  proxyUrl: URL,
  dnsLookupFn?: DnsLookupFn,
): Promise<PinnedTarget> {
  const bareHost = proxyUrl.hostname.replace(/^\[|\]$/g, '');
  if (!bareHost || classifyFetchHost(bareHost) === 'blocked') {
    throw new Error('Proxy address targets a blocked metadata or disallowed network address.');
  }
  const ipVer = isIP(bareHost);
  if (ipVer === 4 || ipVer === 6) {
    if (classifyFetchIP(bareHost) === 'blocked') {
      throw new Error('Proxy address targets a blocked metadata or disallowed network address.');
    }
    return { address: bareHost, family: ipVer };
  }
  const lookup = dnsLookupFn ?? ((host: string) => dnsLookup(host, { all: true }));
  const records = await lookup(bareHost).catch(() => {
    throw new Error(`Unable to resolve proxy host "${proxyUrl.hostname}".`);
  });
  if (!records.length) {
    throw new Error(`Unable to resolve proxy host "${proxyUrl.hostname}".`);
  }
  for (const rec of records) {
    if (classifyFetchIP(rec.address) === 'blocked') {
      throw new Error('Proxy address resolves to a blocked metadata or disallowed network address.');
    }
  }
  const first = records[0];
  return { address: first.address, family: first.family === 6 ? 6 : 4 };
}

function tlsIdentityOptionsForHost(host: string): {
  servername?: string;
  host?: string;
  checkServerIdentity?: typeof tls.checkServerIdentity;
} {
  if (isIP(host) === 0) {
    return { servername: host };
  }
  // RFC 6066 forbids IP literals in TLS SNI; pass host + explicit checkServerIdentity
  // so Node verifies the target IP SAN instead of defaulting to "localhost".
  return {
    host,
    checkServerIdentity: (_hostname, cert) => tls.checkServerIdentity(host, cert),
  };
}

function openHttpConnectTunnel(
  proxyUrl: URL,
  proxyPinned: PinnedTarget,
  targetHost: string,
  targetPort: number,
  signal: AbortSignal,
  tlsCa?: string | Buffer | readonly (string | Buffer)[],
): Promise<net.Socket> {
  return new Promise((resolvePromise, rejectPromise) => {
    signal.throwIfAborted();
    const isHttpsProxy = proxyUrl.protocol === 'https:';
    const mod = isHttpsProxy ? https : http;
    const proxyPort = proxyUrl.port ? Number(proxyUrl.port) : (isHttpsProxy ? 443 : 80);
    const proxyHostname = proxyUrl.hostname.replace(/^\[|\]$/g, '');
    const authority = targetHost.includes(':') ? `[${targetHost}]:${targetPort}` : `${targetHost}:${targetPort}`;
    const headers: Record<string, string> = { Host: authority };
    const proxyAuth = buildProxyAuthorizationHeader(proxyUrl);
    if (proxyAuth) headers['Proxy-Authorization'] = proxyAuth;

    const connectReq = mod.request({
      host: proxyPinned.address,
      family: proxyPinned.family,
      port: proxyPort,
      method: 'CONNECT',
      path: authority,
      headers,
      ...(isHttpsProxy ? tlsIdentityOptionsForHost(proxyHostname) : {}),
      ...(isHttpsProxy && tlsCa ? { ca: tlsCa as string | Buffer | (string | Buffer)[] } : {}),
    });

    const onAbort = () => {
      connectReq.destroy(signal.reason instanceof Error ? signal.reason : new Error('Request aborted.'));
    };
    const cleanup = () => {
      signal.removeEventListener('abort', onAbort);
    };
    signal.addEventListener('abort', onAbort, { once: true });

    connectReq.on('connect', (res, socket, head) => {
      cleanup();
      if ((res.statusCode ?? 0) !== 200) {
        socket.destroy();
        rejectPromise(new Error(`Proxy CONNECT failed with HTTP ${res.statusCode ?? 0}.`));
        return;
      }
      if (head.length > 0) {
        socket.unshift(head);
      }
      resolvePromise(socket);
    });
    connectReq.on('error', err => {
      cleanup();
      rejectPromise(err);
    });
    connectReq.end();
  });
}

function readSocketBytes(socket: net.Socket, count: number, signal: AbortSignal): Promise<Buffer> {
  return new Promise((resolvePromise, rejectPromise) => {
    const chunks: Buffer[] = [];
    let received = 0;
    const tryConsume = () => {
      while (received < count) {
        const piece = socket.read(count - received) as Buffer | null;
        if (!piece) return false;
        chunks.push(piece);
        received += piece.length;
      }
      cleanup();
      resolvePromise(Buffer.concat(chunks));
      return true;
    };
    const onAbort = () => {
      cleanup();
      socket.destroy();
      rejectPromise(signal.reason instanceof Error ? signal.reason : new Error('Request aborted.'));
    };
    const onReadable = () => { tryConsume(); };
    const onError = (err: Error) => { cleanup(); rejectPromise(err); };
    const onClose = () => { cleanup(); rejectPromise(new Error('SOCKS5 proxy closed connection during handshake.')); };
    const cleanup = () => {
      signal.removeEventListener('abort', onAbort);
      socket.off('readable', onReadable);
      socket.off('error', onError);
      socket.off('close', onClose);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    socket.on('readable', onReadable);
    socket.on('error', onError);
    socket.on('close', onClose);
    tryConsume();
  });
}

async function openSocks5Tunnel(
  proxyUrl: URL,
  proxyPinned: PinnedTarget,
  targetHost: string,
  targetPort: number,
  signal: AbortSignal,
): Promise<net.Socket> {
  signal.throwIfAborted();
  const proxyPort = proxyUrl.port ? Number(proxyUrl.port) : 1080;
  const socket = await new Promise<net.Socket>((resolvePromise, rejectPromise) => {
    const s = net.connect({ host: proxyPinned.address, family: proxyPinned.family, port: proxyPort });
    const onAbort = () => {
      s.destroy();
      rejectPromise(signal.reason instanceof Error ? signal.reason : new Error('Request aborted.'));
    };
    const cleanup = () => {
      signal.removeEventListener('abort', onAbort);
      s.off('connect', onConnect);
      s.off('error', onError);
    };
    const onConnect = () => { cleanup(); resolvePromise(s); };
    const onError = (err: Error) => { cleanup(); rejectPromise(err); };
    signal.addEventListener('abort', onAbort, { once: true });
    s.on('connect', onConnect);
    s.on('error', onError);
  });

  try {
    const hasAuth = Boolean(proxyUrl.username || proxyUrl.password);
    socket.write(hasAuth ? Buffer.from([0x05, 0x02, 0x00, 0x02]) : Buffer.from([0x05, 0x01, 0x00]));
    const greeting = await readSocketBytes(socket, 2, signal);
    if (greeting[0] !== 0x05 || greeting[1] === 0xff) {
      throw new Error('SOCKS5 proxy rejected authentication methods.');
    }
    if (greeting[1] === 0x02) {
      const userBuf = Buffer.from(decodeURIComponent(proxyUrl.username), 'utf8');
      const passBuf = Buffer.from(decodeURIComponent(proxyUrl.password), 'utf8');
      if (userBuf.length > 255 || passBuf.length > 255) {
        throw new Error('SOCKS5 proxy credentials exceed maximum length.');
      }
      socket.write(Buffer.concat([Buffer.from([0x01, userBuf.length]), userBuf, Buffer.from([passBuf.length]), passBuf]));
      const authReply = await readSocketBytes(socket, 2, signal);
      if (authReply[1] !== 0x00) {
        throw new Error('SOCKS5 proxy authentication failed.');
      }
    }
    const hostBuf = Buffer.from(targetHost, 'utf8');
    if (hostBuf.length > 255) {
      throw new Error('Target hostname exceeds SOCKS5 maximum length.');
    }
    const portBuf = Buffer.alloc(2);
    portBuf.writeUInt16BE(targetPort, 0);
    socket.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x03, hostBuf.length]), hostBuf, portBuf]));
    const replyHead = await readSocketBytes(socket, 4, signal);
    if (replyHead[0] !== 0x05 || replyHead[1] !== 0x00) {
      throw new Error(`SOCKS5 CONNECT failed with code ${replyHead[1]}.`);
    }
    if (replyHead[3] === 0x01) {
      await readSocketBytes(socket, 6, signal); // IPv4 + port
    } else if (replyHead[3] === 0x03) {
      const lenBuf = await readSocketBytes(socket, 1, signal);
      await readSocketBytes(socket, lenBuf[0] + 2, signal);
    } else if (replyHead[3] === 0x04) {
      await readSocketBytes(socket, 18, signal); // IPv6 + port
    }
    return socket;
  } catch (err) {
    socket.destroy();
    throw err;
  }
}

async function proxiedHttpGet(
  parsed: URL,
  proxyUrl: URL,
  byteLimit: number,
  signal: AbortSignal,
  dnsLookupFn?: DnsLookupFn,
  tlsCa?: string | Buffer | readonly (string | Buffer)[],
  beforeFetch?: () => void,
): Promise<PinnedHttpResponse> {
  signal.throwIfAborted();
  const proxyPinned = await resolvePinnedProxyTarget(proxyUrl, dnsLookupFn);
  beforeFetch?.();
  const isHttps = parsed.protocol === 'https:';
  const defaultPort = isHttps ? 443 : 80;
  const targetPort = parsed.port ? Number(parsed.port) : defaultPort;
  const targetHost = parsed.hostname.replace(/^\[|\]$/g, '');
  const pathAndQuery = `${parsed.pathname || '/'}${parsed.search || ''}`;
  // RFC 7230 §5.3.2: absolute-form request-target MUST NOT include a #fragment.
  const absoluteRequestTarget = `${parsed.origin}${pathAndQuery}`;
  const acceptHeader = 'text/plain, text/markdown, text/html, application/json, application/xml;q=0.9, */*;q=0.5';

  // Direct HTTP-over-HTTP(S) proxy uses absolute-URI form (RFC 7230 §5.3.2).
  if (!isHttps && (proxyUrl.protocol === 'http:' || proxyUrl.protocol === 'https:')) {
    return new Promise((resolvePromise, rejectPromise) => {
      signal.throwIfAborted();
      const isHttpsProxy = proxyUrl.protocol === 'https:';
      const mod = isHttpsProxy ? https : http;
      const proxyPort = proxyUrl.port ? Number(proxyUrl.port) : (isHttpsProxy ? 443 : 80);
      const proxyHostname = proxyUrl.hostname.replace(/^\[|\]$/g, '');
      const headers: Record<string, string> = {
        Host: parsed.host,
        Accept: acceptHeader,
      };
      const proxyAuth = buildProxyAuthorizationHeader(proxyUrl);
      if (proxyAuth) headers['Proxy-Authorization'] = proxyAuth;

      const req = mod.request(
        {
          host: proxyPinned.address,
          family: proxyPinned.family,
          port: proxyPort,
          method: 'GET',
          path: absoluteRequestTarget,
          headers,
          ...(isHttpsProxy ? tlsIdentityOptionsForHost(proxyHostname) : {}),
          ...(isHttpsProxy && tlsCa ? { ca: tlsCa as string | Buffer | (string | Buffer)[] } : {}),
        },
        res => collectIncomingMessage(res, parsed.toString(), byteLimit, cleanup, resolvePromise, rejectPromise),
      );
      const onAbort = () => {
        req.destroy(signal.reason instanceof Error ? signal.reason : new Error('Request aborted.'));
      };
      const cleanup = () => signal.removeEventListener('abort', onAbort);
      signal.addEventListener('abort', onAbort, { once: true });
      req.on('error', err => {
        cleanup();
        rejectPromise(err);
      });
      req.end();
    });
  }

  // Tunneled HTTPS (via HTTP CONNECT) or HTTP/HTTPS via SOCKS5.
  const tunnelSocket = proxyUrl.protocol === 'socks5:' || proxyUrl.protocol === 'socks5h:'
    ? await openSocks5Tunnel(proxyUrl, proxyPinned, targetHost, targetPort, signal)
    : await openHttpConnectTunnel(proxyUrl, proxyPinned, targetHost, targetPort, signal, tlsCa);

  return new Promise((resolvePromise, rejectPromise) => {
    if (signal.aborted) {
      tunnelSocket.destroy();
      rejectPromise(signal.reason instanceof Error ? signal.reason : new Error('Request aborted.'));
      return;
    }
    try { beforeFetch?.(); } catch (error) { tunnelSocket.destroy(); throw error; }
    const connSocket: net.Socket = isHttps
      ? tls.connect({
          socket: tunnelSocket,
          ...tlsIdentityOptionsForHost(targetHost),
          ...(tlsCa ? { ca: tlsCa as string | Buffer | (string | Buffer)[] } : {}),
        })
      : tunnelSocket;

    // Use http.request with createConnection (and no Agent) so Node never bypasses
    // the tunnel socket via https.Agent.
    const req = http.request(
      {
        host: targetHost,
        port: targetPort,
        method: 'GET',
        path: pathAndQuery,
        createConnection: () => connSocket,
        headers: {
          Host: parsed.host,
          Accept: acceptHeader,
          Connection: 'close',
        },
      },
      res => collectIncomingMessage(res, parsed.toString(), byteLimit, cleanup, resolvePromise, rejectPromise),
    );
    const onAbort = () => {
      req.destroy(signal.reason instanceof Error ? signal.reason : new Error('Request aborted.'));
      connSocket.destroy();
      tunnelSocket.destroy();
    };
    const cleanup = () => {
      signal.removeEventListener('abort', onAbort);
      connSocket.destroy();
      tunnelSocket.destroy();
    };
    signal.addEventListener('abort', onAbort, { once: true });
    req.on('error', err => {
      cleanup();
      rejectPromise(err);
    });
    req.end();
  });
}

/**
 * Performs an IP-pinned HTTP/HTTPS GET connecting directly to the already-validated
 * IP address (preventing DNS rebinding TOCTOU between lookup and socket connect)
 * while preserving the original Host header and TLS SNI / IP-SAN verification.
 */
function pinnedHttpGet(
  parsed: URL,
  pinned: PinnedTarget,
  byteLimit: number,
  signal: AbortSignal,
  tlsCa?: string | Buffer | readonly (string | Buffer)[],
): Promise<PinnedHttpResponse> {
  return new Promise((resolvePromise, rejectPromise) => {
    signal.throwIfAborted();
    const isHttps = parsed.protocol === 'https:';
    const mod = isHttps ? https : http;
    const defaultPort = isHttps ? 443 : 80;
    const port = parsed.port ? Number(parsed.port) : defaultPort;
    const hostHeader = parsed.host;
    const servername = parsed.hostname.replace(/^\[|\]$/g, '');
    const pathAndQuery = `${parsed.pathname || '/'}${parsed.search || ''}`;

    const req = mod.request(
      {
        host: pinned.address,
        family: pinned.family,
        port,
        method: 'GET',
        path: pathAndQuery,
        headers: {
          Host: hostHeader,
          Accept: 'text/plain, text/markdown, text/html, application/json, application/xml;q=0.9, */*;q=0.5',
        },
        ...(isHttps ? tlsIdentityOptionsForHost(servername) : {}),
        ...(isHttps && tlsCa ? { ca: tlsCa as string | Buffer | (string | Buffer)[] } : {}),
      },
      res => collectIncomingMessage(res, parsed.toString(), byteLimit, cleanup, resolvePromise, rejectPromise),
    );

    const onAbort = () => {
      req.destroy(signal.reason instanceof Error ? signal.reason : new Error('Request aborted.'));
    };
    const cleanup = () => {
      signal.removeEventListener('abort', onAbort);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    req.on('error', err => {
      cleanup();
      rejectPromise(err);
    });
    req.end();
  });
}

export type SearchToolsOptions = {
  directoryHost?: () => NimiElectronHarnessSecurityHost | null;
  allowLoopbackFetch?: boolean;
  allowPrivateNetworkFetch?: boolean;
  /**
   * Explicit authorization callback invoked before fetching a localhost or
   * private LAN address (including DNS resolutions or HTTP redirects that land
   * on loopback or private LAN). Omitting it or returning false blocks the fetch.
   */
  authorizeLocalOrPrivateFetch?: (
    request: LocalPrivateFetchAuthorizationRequest,
    signal: AbortSignal,
  ) => Promise<boolean> | boolean;
  beforeFetch?: () => void;
  fetchImpl?: typeof fetch;
  dnsLookupImpl?: DnsLookupFn;
  /** Optional env override for proxy resolution (defaults to process.env). */
  env?: Readonly<Record<string, string | undefined>>;
  /** Optional OS system proxy reader override (cached with TTL). */
  readSystemProxy?: () => Promise<SystemProxyConfig | null> | SystemProxyConfig | null;
  /** Optional extra CA certificate(s) for TLS verification (primarily for deterministic tests). */
  tlsCa?: string | Buffer | readonly (string | Buffer)[];
  /** Optional handle-level secure workspace file reader (e.g. SecureWorkspaceExecutionEnv.readWorkspaceFileSecure). */
  readWorkspaceFile?: (relativePosix: string, maxBytes: number) => Promise<Uint8Array>;
};

export function searchTools(workspace: string | (() => string), account: AbortSignal, options: SearchToolsOptions = {}) {
  const resolveWorkspace = () => (typeof workspace === 'function' ? workspace() : workspace);
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  let cachedSystemProxy: SystemProxyConfig | null | undefined;
  let cachedSystemProxyAt = 0;

  async function getSystemProxy(): Promise<SystemProxyConfig | null> {
    if (options.readSystemProxy) {
      const now = Date.now();
      if (cachedSystemProxy !== undefined && now - cachedSystemProxyAt < SYSTEM_PROXY_CACHE_TTL_MS) {
        return cachedSystemProxy;
      }
      const snap = await Promise.resolve(options.readSystemProxy()).catch(() => null);
      cachedSystemProxy = snap;
      cachedSystemProxyAt = Date.now();
      return snap;
    }
    // If tests injected an explicit env map without readSystemProxy, stay hermetic and skip host OS lookup.
    if (options.env) return null;
    const now = Date.now();
    if (cachedSystemProxy !== undefined && now - cachedSystemProxyAt < SYSTEM_PROXY_CACHE_TTL_MS) {
      return cachedSystemProxy;
    }
    const snap = await readOsSystemProxy().catch(() => null);
    cachedSystemProxy = snap;
    cachedSystemProxyAt = Date.now();
    return snap;
  }

  async function readDirectory(root: string, directory: string) {
    const host = options.directoryHost?.();
    if (!host) return readdir(directory, { withFileTypes: true });
    const entries = await host.listWorkspaceDirectory({workspaceRoot: root, relativePath: toPosixRelative(root,directory) || '.'});
    return entries.map(({ name, directory }) => ({ name, isDirectory: () => directory, isFile: () => !directory, isSymbolicLink: () => false }));
  }

  return defineExtension({
    name: 'nimi-harness.search-tools',
    tools: [
      defineTool({
        name: 'glob',
        description: 'Find files matching a glob pattern inside the session workspace (e.g. "**/*.ts", "src/*.tsx"). Automatically ignores .git, node_modules, and dist directories.',
        parameters: obj({
          pattern: str({ description: 'Glob pattern relative to the search root, e.g. "**/*.ts" or "*.md".' }),
          path: opt(str({ description: 'Optional subfolder relative to the workspace root.' })),
          limit: opt(int({ description: 'Maximum matches to return (1-200, default 100).' })),
        }),
        replay: 'safe',
        async execute({ pattern, path: subPath, limit }, _api, ctx) {
          const signal = ctx.abortSignal ? AbortSignal.any([account, ctx.abortSignal]) : account;
          signal.throwIfAborted();
          if (!pattern.trim() || pattern.length > 500) throw new Error('Provide a non-empty glob pattern of up to 500 characters.');
          const maxMatches = Math.max(1, Math.min(200, limit ?? 100));
          const { root, target, isFile } = await resolveWorkspaceTarget(resolveWorkspace(), subPath);
          const matcher = globToRegExp(pattern);
          const matches: string[] = [];
          let truncated = false;
          let visited = 0;

          if (isFile) {
            const rel = toPosixRelative(root, target);
            if (!isSensitivePath(rel, root) && matcher.test(rel)) matches.push(rel);
          } else {
            const queue: string[] = [target];
            while (queue.length > 0 && !truncated) {
              signal.throwIfAborted();
              const current = queue.shift()!;
              let entries;
              try {
                entries = await readDirectory(root,current);
              } catch {
                continue;
              }
              entries.sort((a, b) => a.name.localeCompare(b.name));
              for (const entry of entries) {
                signal.throwIfAborted();
                if (++visited > MAX_WALK_ENTRIES) {
                  truncated = true;
                  break;
                }
                if (entry.isSymbolicLink()) continue;
                const full = join(current, entry.name);
                if (entry.isDirectory()) {
                  if (isIgnoredDirectory(entry.name)) continue;
                  queue.push(full);
                } else if (entry.isFile()) {
                  const relFromTarget = toPosixRelative(target, full);
                  const relFromRoot = toPosixRelative(root, full);
                  if (isSensitivePath(relFromRoot, root)) continue;
                  if (matcher.test(relFromTarget) || matcher.test(relFromRoot)) {
                    matches.push(relFromRoot);
                    if (matches.length >= maxMatches) {
                      truncated = true;
                      break;
                    }
                  }
                }
              }
            }
          }

          const summary = matches.length
            ? matches.join('\n') + (truncated ? `\n... (truncated at ${matches.length} matches)` : '')
            : 'No matching files found.';
          return {
            output: [{ type: 'text', text: summary }],
            details: { pattern, matches, truncated },
          };
        },
      }),

      defineTool({
        name: 'grep',
        description: 'Search text or regex across files in the session workspace, returning file paths, 1-based line numbers, and line excerpts. Automatically skips .git, node_modules, dist directories, and binary files.',
        parameters: obj({
          pattern: str({ description: 'Regular expression or literal string to search for.' }),
          path: opt(str({ description: 'Optional file or subfolder relative to the workspace root.' })),
          glob: opt(str({ description: 'Optional file glob filter, e.g. "**/*.ts" or "*.md".' })),
          literal: opt(bool({ description: 'If true, match pattern literally instead of as a regular expression.' })),
          ignoreCase: opt(bool({ description: 'If true, perform a case-insensitive search.' })),
          limit: opt(int({ description: 'Maximum matching lines to return (1-200, default 80).' })),
        }),
        replay: 'safe',
        async execute({ pattern, path: subPath, glob: fileGlob, literal, ignoreCase, limit }, _api, ctx) {
          const signal = ctx.abortSignal ? AbortSignal.any([account, ctx.abortSignal]) : account;
          signal.throwIfAborted();
          if (!pattern || pattern.length > 500) throw new Error('Provide a non-empty search pattern of up to 500 characters.');
          let regex: RegExp;
          try {
            regex = new RegExp(literal ? escapeRegex(pattern) : pattern, ignoreCase ? 'i' : '');
          } catch (error) {
            throw new Error(`Invalid search pattern: ${error instanceof Error ? error.message : String(error)}`);
          }
          const fileMatcher = fileGlob?.trim() ? globToRegExp(fileGlob) : undefined;
          const maxMatches = Math.max(1, Math.min(200, limit ?? 80));
          const { root, target, isFile } = await resolveWorkspaceTarget(resolveWorkspace(), subPath);

          const filesToScan: string[] = [];
          let truncated = false;
          if (isFile) {
            filesToScan.push(target);
          } else {
            const queue: string[] = [target];
            let visited = 0;
            while (queue.length > 0 && filesToScan.length < MAX_GREP_FILES) {
              signal.throwIfAborted();
              const current = queue.shift()!;
              let entries;
              try {
                entries = await readDirectory(root,current);
              } catch {
                continue;
              }
              entries.sort((a, b) => a.name.localeCompare(b.name));
              for (const entry of entries) {
                signal.throwIfAborted();
                if (++visited > MAX_WALK_ENTRIES) {
                  truncated = true;
                  break;
                }
                if (entry.isSymbolicLink()) continue;
                const full = join(current, entry.name);
                if (entry.isDirectory()) {
                  if (isIgnoredDirectory(entry.name)) continue;
                  queue.push(full);
                } else if (entry.isFile()) {
                  const relFromTarget = toPosixRelative(target, full);
                  const relFromRoot = toPosixRelative(root, full);
                  if (isSensitivePath(relFromRoot, root)) continue;
                  if (!fileMatcher || fileMatcher.test(relFromTarget) || fileMatcher.test(relFromRoot) || fileMatcher.test(entry.name)) {
                    filesToScan.push(full);
                    if (filesToScan.length >= MAX_GREP_FILES) {
                      truncated = true;
                      break;
                    }
                  }
                }
              }
            }
          }

          const matches: { file: string; line: number; text: string }[] = [];
          let outputBytes = 0;
          const formattedLines: string[] = [];

          const rootPrefix = root.endsWith(sep) ? root : root + sep;
          for (const filePath of filesToScan) {
            signal.throwIfAborted();
            if (matches.length >= maxMatches || outputBytes >= MAX_GREP_OUTPUT_BYTES) {
              truncated = true;
              break;
            }
            let handle;
            try {
              const relCheck = toPosixRelative(root, filePath);
              if (isSensitivePath(relCheck, root)) continue;
              let fullBuffer: Buffer;
              let rel = relCheck;
              if (options.readWorkspaceFile) {
                const rawBytes = await options.readWorkspaceFile(relCheck, MAX_GREP_FILE_BYTES);
                if (rawBytes.byteLength === 0 || rawBytes.byteLength > MAX_GREP_FILE_BYTES) continue;
                const probeLen = Math.min(4096, rawBytes.byteLength);
                if (Buffer.from(rawBytes.buffer, rawBytes.byteOffset, probeLen).includes(0)) continue;
                fullBuffer = Buffer.from(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
              } else {
                const realFile = await realpath(filePath);
                if (realFile !== root && !realFile.startsWith(rootPrefix)) continue;
                const realRel = toPosixRelative(root, realFile);
                if (isSensitivePath(realRel, root)) continue;
                handle = await open(realFile, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
                const info = await handle.stat();
                if (!info.isFile() || info.size === 0 || info.size > MAX_GREP_FILE_BYTES) continue;
                const probeLen = Math.min(4096, info.size);
                const probe = Buffer.allocUnsafe(probeLen);
                const { bytesRead } = await handle.read(probe, 0, probeLen, 0);
                if (probe.subarray(0, bytesRead).includes(0)) continue; // Skip binary files.

                fullBuffer = info.size <= probeLen
                  ? probe.subarray(0, bytesRead)
                  : await handle.readFile({ signal });
                rel = realRel;
              }
              const lines = fullBuffer.toString('utf8').split(/\r?\n/);
              for (let index = 0; index < lines.length; index++) {
                const lineText = lines[index];
                if (!regex.test(lineText)) continue;
                const excerpt = lineText.length > MAX_LINE_EXCERPT
                  ? lineText.slice(0, MAX_LINE_EXCERPT) + '…'
                  : lineText;
                const formatted = `${rel}:${index + 1}: ${excerpt}`;
                const nextBytes = outputBytes + Buffer.byteLength(formatted, 'utf8') + 1;
                if (formattedLines.length > 0 && nextBytes > MAX_GREP_OUTPUT_BYTES) {
                  truncated = true;
                  break;
                }
                outputBytes = nextBytes;
                formattedLines.push(formatted);
                matches.push({ file: rel, line: index + 1, text: excerpt });
                if (matches.length >= maxMatches) {
                  truncated = true;
                  break;
                }
              }
            } catch (error) {
              if ((error as { name?: string })?.name === 'AbortError') throw error;
              continue;
            } finally {
              await handle?.close().catch(() => {});
            }
          }

          const outputText = formattedLines.length
            ? formattedLines.join('\n') + (truncated ? `\n... (truncated at ${formattedLines.length} matches)` : '')
            : 'No matches found.';
          return {
            output: [{ type: 'text', text: outputText }],
            details: { pattern, count: matches.length, truncated },
          };
        },
      }),

      defineTool({
        name: 'web_fetch',
        description: 'Fetch text content from an HTTP or HTTPS URL with bounded timeout and byte size limit. Requires user approval.',
        parameters: obj({
          url: str({ description: 'HTTP or HTTPS URL to fetch.' }),
          maxBytes: opt(int({ description: 'Maximum response bytes to read (default 131072, max 524288).' })),
          timeoutMs: opt(int({ description: 'Request timeout in milliseconds (default 15000, max 30000).' })),
        }),
        replay: 'unsafe',
        async execute({ url, maxBytes, timeoutMs }, _api, ctx) {
          const signal = ctx.abortSignal ? AbortSignal.any([account, ctx.abortSignal]) : account;
          signal.throwIfAborted();
          let parsed: URL;
          try {
            parsed = new URL(url);
          } catch {
            throw new Error('Provide a valid HTTP or HTTPS URL.');
          }
          const byteLimit = Math.max(1024, Math.min(MAX_FETCH_BYTES, maxBytes ?? DEFAULT_FETCH_BYTES));
          const timeout = Math.max(1000, Math.min(MAX_FETCH_TIMEOUT_MS, timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS));
          let currentUrl = parsed;
          let finalUrl = parsed.toString();
          let status = 0;
          let contentType = 'application/octet-stream';
          let rawBuffer: Buffer = Buffer.alloc(0);
          let totalBytes = 0;
          let truncatedByBytes = false;

          // Pass the cancellation signal (not the per-hop network timeout) to user
          // authorization prompts so reviewing a local/private confirmation card
          // does not time out after DEFAULT_FETCH_TIMEOUT_MS.
          const policyForHop = (isRedirect: boolean): FetchPolicyContext => ({
            allowLoopbackFetch: Boolean(options.allowLoopbackFetch),
            allowPrivateNetworkFetch: Boolean(options.allowPrivateNetworkFetch),
            authorizeLocalOrPrivateFetch: options.authorizeLocalOrPrivateFetch,
            isRedirect,
            signal,
          });

          if (options.fetchImpl) {
            // Test-injected fetch implementation: enforce full network policy & authorization boundary on every hop.
            const testDns = options.dnsLookupImpl ?? null;
            let response!: Response;
            let hopSignal: AbortSignal = signal;
            for (let hop = 0; hop <= 5; hop++) {
              await resolvePinnedFetchTarget(currentUrl, policyForHop(hop > 0), testDns);
              hopSignal = AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
              options.beforeFetch?.();
              response = await fetchFn(currentUrl.toString(), {
                method: 'GET',
                redirect: 'manual',
                signal: hopSignal,
                headers: {
                  Accept: 'text/plain, text/markdown, text/html, application/json, application/xml;q=0.9, */*;q=0.5',
                },
              });
              if (response.status >= 300 && response.status < 400) {
                const location = response.headers.get('location');
                if (!location) break;
                if (hop === 5) throw new Error('Too many redirects while fetching URL.');
                currentUrl = new URL(location, currentUrl);
                continue;
              }
              break;
            }
            status = response.status;
            finalUrl = response.url || currentUrl.toString();
            contentType = response.headers.get('content-type') ?? 'application/octet-stream';
            const chunks: Uint8Array[] = [];
            if (response.body) {
              const reader = response.body.getReader();
              try {
                for (;;) {
                  hopSignal.throwIfAborted();
                  const { done, value } = await reader.read();
                  if (done) break;
                  if (!value) continue;
                  const remaining = byteLimit - totalBytes;
                  if (value.byteLength > remaining) {
                    chunks.push(value.subarray(0, remaining));
                    totalBytes += remaining;
                    truncatedByBytes = true;
                    await reader.cancel().catch(() => {});
                    break;
                  }
                  chunks.push(value);
                  totalBytes += value.byteLength;
                }
              } finally {
                reader.releaseLock();
              }
            }
            rawBuffer = Buffer.concat(chunks.map(c => Buffer.from(c.buffer, c.byteOffset, c.byteLength)));
          } else {
            // Production path: validate policy per hop, route through env/system HTTP(S)/SOCKS5 proxy
            // when configured, or resolve DNS once per hop and connect directly to the validated IP.
            const activeEnv = options.env ?? process.env;
            let pinnedRes!: PinnedHttpResponse;
            for (let hop = 0; hop <= 5; hop++) {
              const hopPolicy = policyForHop(hop > 0);
              const { hostClass, literalIP } = validateFetchUrlSyntaxAndBlocked(currentUrl);
              let proxyUrl = resolveFetchProxyUrl(currentUrl, activeEnv, null);
              if (!proxyUrl && hostClass !== 'loopback') {
                const sysProxy = await getSystemProxy();
                proxyUrl = resolveFetchProxyUrl(currentUrl, activeEnv, sysProxy);
              }
              if (proxyUrl) {
                await enforceClassificationPolicy(hostClass, currentUrl, literalIP, hopPolicy);
                const hopSignal = AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
                pinnedRes = await proxiedHttpGet(currentUrl, proxyUrl, byteLimit, hopSignal, options.dnsLookupImpl, options.tlsCa, options.beforeFetch);
              } else {
                const pinned = await resolvePinnedFetchTarget(currentUrl, hopPolicy, options.dnsLookupImpl);
                const hopSignal = AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
                options.beforeFetch?.();
                pinnedRes = await pinnedHttpGet(currentUrl, pinned, byteLimit, hopSignal, options.tlsCa);
              }
              if (pinnedRes.status >= 300 && pinnedRes.status < 400) {
                const location = pinnedRes.headers['location'];
                if (!location) break;
                if (hop === 5) throw new Error('Too many redirects while fetching URL.');
                currentUrl = new URL(location, currentUrl);
                continue;
              }
              break;
            }
            status = pinnedRes.status;
            finalUrl = pinnedRes.url;
            contentType = pinnedRes.headers['content-type'] ?? 'application/octet-stream';
            rawBuffer = pinnedRes.body;
            totalBytes = rawBuffer.byteLength;
            truncatedByBytes = pinnedRes.truncatedByBytes;
          }

          const rawText = rawBuffer.toString('utf8');
          const preview = textPreview(rawText, 16384);
          const payload = {
            url: finalUrl,
            status,
            contentType,
            bytesRead: totalBytes,
            truncated: truncatedByBytes || preview.truncated,
            text: preview.text,
          };
          return {
            output: [{ type: 'text', text: JSON.stringify(payload) }],
            details: { url: payload.url, status: payload.status, bytesRead: payload.bytesRead, truncated: payload.truncated },
          };
        },
      }),
    ],
  });
}
