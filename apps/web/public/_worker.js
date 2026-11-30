const PORTAL_ORIGIN = 'https://nimi.ai';

const storeSlug = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const storeReserved = new Set(['home','media','taxonomy','publishers','search','genres','new','featured','api']);
async function edgeCatalog(env, suffix, signal) {
  const response = await env.APP_HOST.fetch(new Request('https://catalog.internal/.well-known/nimi-apps' + suffix, {
    method:'GET', headers:{Accept:'application/json'}, redirect:'manual', signal,
  }));
  if (!response.ok) { await response.body?.cancel(); return null; }
  const body = await response.json();
  return body?.schema_version === 2 ? body : null;
}
async function storeMetadata(response, url, slug, env) {
  try {
    const p = await edgeCatalog(env,'/'+slug,AbortSignal.timeout(300));
    if (!p || p.slug!==slug || p.blocked) return response;
    const locale = url.searchParams.get('lang')==='zh'?'zh':'en';
    const title = (p.names?.[locale] || p.display_name) + ' | Nimi';
    const description = p.summaries?.[locale] || '';
    const slot = p.media?.capsule_wide, cover = slot?.locales?.[locale] ?? slot?.default;
    const builder = new HTMLRewriter().on('title',{element(el){el.setInnerContent(title);}});
    const values = {
      'meta[property="og:title"]':title,'meta[name="twitter:title"]':title,
      'meta[property="og:description"]':description,'meta[name="description"]':description,'meta[name="twitter:description"]':description,
      'meta[property="og:url"]':PORTAL_ORIGIN + '/apps/' + slug,
    };
    if (typeof cover?.url === 'string' && cover.url.startsWith('https://media.nimi.ai/')) {
      values['meta[property="og:image"]']=cover.url;values['meta[name="twitter:image"]']=cover.url;
    }
    for (const [selector,content] of Object.entries(values)) builder.on(selector,{element(el){el.setAttribute('content',content);}});
    builder.on('link[rel="canonical"]',{element(el){el.setAttribute('href',PORTAL_ORIGIN+'/apps/'+slug);}});
    return builder.transform(response);
  } catch {return response;}
}
async function storeSitemap(request, env) {
  const original=await env.ASSETS.fetch(request);
  if (!original.ok) return original;
  try {
    let after=null;const urls=[],seen=new Set(), deadline=AbortSignal.timeout(3000);
    do {
      const page=await edgeCatalog(env,after?'?after='+encodeURIComponent(after):'',deadline);
      if (!page || !Array.isArray(page.products)) return original;
      for (const p of page.products) if (!p.blocked&&typeof p.slug==='string'&&storeSlug.test(p.slug)&&!storeReserved.has(p.slug)) urls.push('<url><loc>'+PORTAL_ORIGIN+'/apps/'+p.slug+'</loc></url>');
      after=page.next;
      if (after!==null && (typeof after!=='string'||seen.has(after)||after.length>2048)) return original;
      seen.add(after);
    } while(after);
    if (request.method==='HEAD') return new Response(null,{headers:{'Content-Type':'application/xml; charset=utf-8','Cache-Control':'no-store'}});
    const xml=(await original.text()).replace(/<url>[\s\S]*?<\/url>/gu,item=>/<loc>https:\/\/nimi\.ai\/apps\/[^<]+<\/loc>/u.test(item)?'':item);
    return new Response(xml.replace('</urlset>',urls.join('\n')+'\n</urlset>'),{headers:{'Content-Type':'application/xml; charset=utf-8','Cache-Control':'no-store'}});
  } catch {return original;}
}

function isAccountPath(pathname) {
  return /^\/(?:login|register)(?:\/|$)/u.test(pathname)
    || pathname === '/account' || pathname.startsWith('/account/');
}

// Static hosting only. Realm owns sessions; Runtime owns management and AI.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const accountPath = isAccountPath(url.pathname);
    const productionHost = ['nimi.ai', 'www.nimi.ai', 'web.nimi.ai', 'nimi.xyz', 'www.nimi.xyz'].includes(url.hostname);
    if (productionHost) {
      if (url.origin !== PORTAL_ORIGIN) {
        return new Response(null, {
          status: 308,
          headers: {
            Location: `${PORTAL_ORIGIN}${url.pathname}${url.search}`,
            'Cache-Control': 'no-store',
            'Referrer-Policy': 'no-referrer',
          },
        });
      }
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed', {
        status: 405, headers: { Allow: 'GET, HEAD', 'Cache-Control': 'no-store' },
      });
    }
    if (url.pathname === '/.well-known/nimi-apps' || url.pathname.startsWith('/.well-known/nimi-apps/')) {
      const forwardHeaders = new Headers();
      if (url.pathname.startsWith('/.well-known/nimi-apps/media/')) {
        const ifNoneMatch = request.headers.get('If-None-Match');
        if (ifNoneMatch) forwardHeaders.set('If-None-Match', ifNoneMatch);
      }
      if (env.APP_HOST) {
        if (productionHost && url.origin !== PORTAL_ORIGIN) {
          return new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } });
        }
        const target = new URL(url.pathname + url.search, 'https://catalog.internal');
        const result = await env.APP_HOST.fetch(new Request(target, { method: request.method, headers: forwardHeaders, redirect: 'manual' }));
        if (result.status >= 300 && result.status < 400 && result.status !== 304) {
          await result.body?.cancel();
          return new Response(null, { status: 502, headers: { 'Cache-Control': 'no-store' } });
        }
        return new Response(request.method === 'HEAD' || result.status === 304 ? null : result.body, { status: result.status, headers: result.headers });
      }
      if (!productionHost && env.PREVIEW_CATALOG_ORIGIN) {
        const previewUpstream = new URL(url.pathname + url.search, env.PREVIEW_CATALOG_ORIGIN);
        const result = await fetch(previewUpstream, { method: request.method, headers: forwardHeaders, redirect: 'manual' });
        if (result.status >= 300 && result.status < 400 && result.status !== 304) {
          await result.body?.cancel();
          return new Response(null, { status: 502, headers: { 'Cache-Control': 'no-store' } });
        }
        return new Response(request.method === 'HEAD' || result.status === 304 ? null : result.body, { status: result.status, headers: result.headers });
      }
      return new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } });
    }
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
    }
    // Retired page URLs must return Gone before Pages falls back to index.html.
    if (/^\/blueyard(?:\.html)?\/?$/u.test(url.pathname)) {
      return new Response(request.method === 'HEAD' ? null : 'Gone', { status: 410 });
    }

    if (productionHost && env.APP_HOST && url.pathname === '/sitemap.xml') return storeSitemap(request, env);
    const asset = await env.ASSETS.fetch(request);
    const response = new Response(asset.body, asset);
    response.headers.set('X-Content-Type-Options', 'nosniff');
    response.headers.set('X-Frame-Options', 'DENY');
    // The native authorization form must send its real Origin to Realm. With
    // no-referrer, browsers send Origin: null for navigation-mode POSTs.
    // Keep callback documents private and never include a path or query here.
    const runtimeConnectDocument = url.origin === PORTAL_ORIGIN
      && (url.pathname === '/account/connect' || url.pathname === '/account/connect/');
    response.headers.set('Referrer-Policy', runtimeConnectDocument ? 'strict-origin' : 'no-referrer');
    response.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    response.headers.set('Strict-Transport-Security', 'max-age=31536000');
    response.headers.set('Content-Security-Policy', "base-uri 'self'; object-src 'none'; frame-ancestors 'none'");
    if (accountPath) response.headers.set('Cache-Control', 'no-store');
    if (!productionHost) {
      response.headers.set('X-Robots-Tag', 'noindex');
      // Preview HTML can be inspected, but cannot call production Realm or initiate forms there.
      response.headers.append('Content-Security-Policy', "connect-src 'self'; form-action 'self'");
    }
    const detail = /^\/apps\/([^/]+)\/?$/u.exec(url.pathname);
    if (productionHost && env.APP_HOST && request.method === 'GET' && detail && storeSlug.test(detail[1]) && !storeReserved.has(detail[1])) return storeMetadata(response, url, detail[1], env);
    return response;
  },
};
