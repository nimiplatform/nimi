// @nimi-authority: rule.nimi.platform.app-ecosystem.hosted-web-preview-sandbox

export const HOSTED_WEB_PREVIEW_SANDBOX_ORIGIN = 'https://sandbox.nimi.xyz';
export const HOSTED_WEB_PREVIEW_SANDBOX_PATH = '/frame';
export const HOSTED_WEB_PREVIEW_SANDBOX_URL = `${HOSTED_WEB_PREVIEW_SANDBOX_ORIGIN}${HOSTED_WEB_PREVIEW_SANDBOX_PATH}`;
export const DEV_PREVIEW_SANDBOX_PATH = '/__nimi/sandbox/frame';
export const PREVIEW_SANDBOX_MAX_HTML_LENGTH = 16 * 1024 * 1024;
export const ALLOWED_PREVIEW_SANDBOX_URLS = Object.freeze([
  HOSTED_WEB_PREVIEW_SANDBOX_URL,
  DEV_PREVIEW_SANDBOX_PATH,
]);
export const RESERVED_HOSTED_WEB_SLUGS = Object.freeze(new Set([
  'www',
  'api',
  'docs',
  'send',
  'avatar',
  'admin',
  'auth',
  'login',
  'account',
  'realm',
  'registry',
  'status',
  'home',
  'media',
  'taxonomy',
  'publishers',
  'search',
  'genres',
  'new',
  'featured',
  'sandbox',
]));

export function buildPreviewSandboxCsp({ frameAncestors = 'https://*.nimi.xyz' } = {}) {
  return [
    'sandbox allow-scripts',
    "default-src 'none'",
    "script-src 'unsafe-inline' 'unsafe-eval' blob: data:",
    "style-src 'unsafe-inline' https: blob: data:",
    'img-src https: data: blob:',
    'font-src https: data: blob:',
    'media-src data: blob:',
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    `frame-ancestors ${frameAncestors}`,
  ].join('; ');
}

export function buildPreviewSandboxHeaders({
  frameAncestors = 'https://*.nimi.xyz',
  includeHsts = true,
  cacheControl = 'no-cache',
} = {}) {
  return {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': cacheControl,
    'Content-Security-Policy': buildPreviewSandboxCsp({ frameAncestors }),
    'Cross-Origin-Resource-Policy': 'cross-origin',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    ...(includeHsts ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}),
  };
}

const PREVIEW_SANDBOX_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Nimi Preview Sandbox</title>
<style>html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent}</style>
</head>
<body>
<iframe id="stage" sandbox="allow-scripts" allow="fullscreen" allowfullscreen style="position:fixed;inset:0;width:100%;height:100%;border:0;background:transparent"></iframe>
<script>
(function () {
  var MAX_HTML_LENGTH = ${PREVIEW_SANDBOX_MAX_HTML_LENGTH};
  var stage = document.getElementById('stage');
  window.addEventListener('message', function (event) {
    if (event.source !== window.parent) return;
    var data = event.data;
    if (!data || typeof data !== 'object' || data.type !== 'nimi:sandbox-render') return;
    if (typeof data.html !== 'string' || data.html.length > MAX_HTML_LENGTH) return;
    stage.srcdoc = data.html;
    window.parent.postMessage({ type: 'nimi:sandbox-rendered', token: data.token }, '*');
  });
  if (window.parent && window.parent !== window) {
    window.parent.postMessage({ type: 'nimi:sandbox-ready' }, '*');
  }
})();
</script>
</body>
</html>
`;

export function buildPreviewSandboxHtml() {
  return PREVIEW_SANDBOX_HTML;
}
