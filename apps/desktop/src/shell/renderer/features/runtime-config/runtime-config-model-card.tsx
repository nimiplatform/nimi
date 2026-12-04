import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeRaw from 'rehype-raw';
import rehypeSlug from 'rehype-slug';
import rehypeSanitize, { defaultSchema, type Options as RehypeSanitizeOptions } from 'rehype-sanitize';
import { Button, InlineAlert } from '@nimiplatform/kit/ui';
import { openExternalUrl } from '@nimiplatform/kit/shell/renderer/bridge';
import { DesktopRecessedWell } from '../../components/desktop-unified-stage-shell.js';
import { useRuntimeConfigLocalEnvironmentClient } from './runtime-config-local-environment-sdk-service';

const HF_ORIGIN = 'https://huggingface.co';
const HF_CDN_UPLOADS_ORIGIN = 'https://cdn-uploads.huggingface.co';
const HF_MODEL_CARD_BASE_PATH = /^\/([^/]+)\/([^/]+)\/resolve\/([0-9a-f]{40})\/?$/;

// Only img.src goes through the repository image policy.
const MODEL_CARD_SANITIZE_SCHEMA: RehypeSanitizeOptions = {
  ...defaultSchema,
  tagNames: defaultSchema.tagNames?.filter((tag) => tag !== 'picture' && tag !== 'source'),
  attributes: {
    ...defaultSchema.attributes,
    img: (defaultSchema.attributes?.img ?? []).filter((attr) => attr !== 'longDesc' && attr !== 'srcSet'),
  },
};

function isSafePathSegment(segment: string): boolean {
  if (!segment) return false;
  try {
    const decoded = decodeURIComponent(segment);
    if (!decoded || decoded === '.' || decoded === '..') return false;
    if (decoded.includes('/') || decoded.includes('\\') || decoded.includes('\0')) return false;
    return true;
  } catch {
    return false;
  }
}

function parseModelCardImageScope(baseUrl: string): { resolvePrefix: string; blobPrefix: string } | null {
  try {
    const base = new URL(baseUrl);
    if (base.origin !== HF_ORIGIN || base.username || base.password) return null;
    const match = HF_MODEL_CARD_BASE_PATH.exec(base.pathname);
    if (!match) return null;
    const [, owner, repo, revision] = match;
    if (!owner || !repo || !revision) return null;
    if (!isSafePathSegment(owner) || !isSafePathSegment(repo)) return null;
    return {
      resolvePrefix: `/${owner}/${repo}/resolve/${revision}/`,
      blobPrefix: `/${owner}/${repo}/blob/${revision}/`,
    };
  } catch {
    return null;
  }
}

export function modelCardBody(markdown: string): string {
  const body = markdown.replace(/^\uFEFF/, '').replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '').trim();
  const lines = body.split('\n');
  const result: string[] = [];
  let fence = '';
  // HF accepts an unindented table directly after a list. GFM needs a block
  // boundary there; keep the document text and fenced examples unchanged.
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (marker) {
      if (!fence) fence = marker[1]!;
      else if (marker[1]![0] === fence[0] && marker[1]!.length >= fence.length && line.slice(marker[0].length).trim() === '') fence = '';
    }
    if (!fence && line.startsWith('|') && /^\|? *:?-{3,}:? *(?:\| *:?-{3,}:? *)+\|?\s*$/.test(lines[index + 1] ?? '') && index > 0 && lines[index - 1]!.trim()) {
      result.push('');
    }
    result.push(line);
  }
  return result.join('\n');
}

export function modelCardUrl(value: string, baseUrl: string, image: boolean): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (!image && trimmed.startsWith('#')) return '#user-content-' + trimmed.slice(1);
  if (image) {
    const scope = parseModelCardImageScope(baseUrl);
    if (!scope) return '';
    try {
      const url = new URL(trimmed, `${HF_ORIGIN}${scope.resolvePrefix}`);
      if (url.username || url.password) return '';
      if (url.origin === HF_CDN_UPLOADS_ORIGIN) {
        if (!url.pathname.startsWith('/')) return '';
        const relativePath = url.pathname.slice(1);
        if (!relativePath || !relativePath.split('/').every(isSafePathSegment)) return '';
        const rawAfterOrigin = trimmed.replace(/^(?:https?:)?\/\/[^/?#]*/i, '').split(/[?#]/, 1)[0] ?? '';
        if (!rawAfterOrigin.startsWith('/') || !rawAfterOrigin.slice(1).split('/').every(isSafePathSegment)) return '';
        return url.href;
      }
      if (url.origin !== HF_ORIGIN) return '';
      // HF blob pages return HTML; embedded repository images need raw content.
      if (url.pathname.startsWith(scope.blobPrefix)) {
        url.pathname = scope.resolvePrefix + url.pathname.slice(scope.blobPrefix.length);
      }
      if (!url.pathname.startsWith(scope.resolvePrefix)) return '';
      const relativePath = url.pathname.slice(scope.resolvePrefix.length);
      if (!relativePath) return '';
      if (!relativePath.split('/').every(isSafePathSegment)) return '';
      return url.href;
    } catch {
      return '';
    }
  }
  try {
    const url = new URL(trimmed, baseUrl);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
    if (!/^(?:https?:)?\/\//i.test(trimmed)) url.pathname = url.pathname.replace('/resolve/', '/blob/');
    return url.href;
  } catch {
    return '';
  }
}

export function ModelCardMarkdown(props: { readonly markdown: string; readonly baseUrl: string }) {
  return (
    <div className="min-w-0 break-words text-sm leading-7 text-[var(--nimi-text-secondary)] [&_h1]:my-5 [&_h1]:text-xl [&_h2]:my-5 [&_h2]:text-lg [&_h3]:my-4 [&_h3]:text-base [&_h4]:my-3 [&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-semibold [&_h4]:font-semibold [&_p]:my-3 [&_ul]:my-3 [&_ul]:list-disc [&_ul]:pl-6 [&_ol]:my-3 [&_ol]:list-decimal [&_ol]:pl-6 [&_li]:my-1 [&_pre]:my-4 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-[var(--nimi-surface-active)] [&_pre]:p-4 [&_code]:font-mono [&_code]:text-xs [&_blockquote]:my-4 [&_blockquote]:border-l-4 [&_blockquote]:border-[var(--nimi-action-primary-bg)] [&_blockquote]:bg-[var(--nimi-surface-active)] [&_blockquote]:px-4 [&_blockquote]:py-1 [&_hr]:my-6 [&_hr]:border-[var(--nimi-border-subtle)] [&_summary]:cursor-pointer [&_summary]:font-medium [&_details]:my-4 [&_th]:border [&_th]:border-[var(--nimi-border-subtle)] [&_th]:px-3 [&_th]:py-2 [&_td]:border [&_td]:border-[var(--nimi-border-subtle)] [&_td]:px-3 [&_td]:py-2">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeRaw, rehypeSlug, [rehypeSanitize, MODEL_CARD_SANITIZE_SCHEMA]]}
        urlTransform={(url, key) => modelCardUrl(url, props.baseUrl, key === 'src')}
        components={{
          a: ({ node: _node, href, children, ...rest }) => href ? (
            <a {...rest} href={href} className="text-[var(--nimi-action-primary-bg)] underline underline-offset-2" onClick={(event) => {
              if (href.startsWith('#')) return;
              event.preventDefault();
              void openExternalUrl(href);
            }}>{children}</a>
          ) : <a {...rest}>{children}</a>,
          img: ({ node: _node, src, alt, ...image }) => {
            if (!src) {
              return alt ? <span>{alt}</span> : null;
            }
            return <img {...image} src={src} alt={alt} loading="lazy" className="my-3 inline-block h-auto max-w-full" />;
          },
          table: ({ children }) => <div className="my-4 overflow-x-auto"><table className="w-full border-collapse text-xs">{children}</table></div>,
        }}
      >{modelCardBody(props.markdown)}</ReactMarkdown>
    </div>
  );
}

// @nimi-authority: rule.nimi.runtime.local-compute.r026
export function ModelAboutCard(props: { readonly modelLocator?: string; readonly offerRef?: string }) {
  const { t } = useTranslation();
  const client = useRuntimeConfigLocalEnvironmentClient();
  const card = useQuery({
    queryKey: ['model-market', 'model-card', props.modelLocator ?? '', props.offerRef ?? ''],
    queryFn: () => client.getCatalogModelCard(props),
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
  });
  return (
    <DesktopRecessedWell padding="md" className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--nimi-border-subtle)] pb-3">
        <h3 className="text-sm font-semibold text-[var(--nimi-text-primary)]">{t('runtimeConfig.recommend.modelCardTitle')}</h3>
        {card.data ? <Button size="sm" tone="ghost" onClick={() => { void openExternalUrl(card.data.sourceUrl); }}>{t('runtimeConfig.recommend.modelCardSource')}</Button> : null}
      </div>
      {card.isPending ? <p role="status" className="text-sm text-[var(--nimi-text-muted)]">{t('Common.loading')}</p> : null}
      {card.isError ? <InlineAlert tone="danger"><p>{t('runtimeConfig.recommend.modelCardFailed')}</p><p className="mt-1 break-words text-xs">{card.error.message}</p><Button size="sm" tone="ghost" onClick={() => { void card.refetch(); }}>{t('runtimeConfig.recommend.modelCardRetry')}</Button></InlineAlert> : null}
      {card.data ? modelCardBody(card.data.markdown) ? <ModelCardMarkdown markdown={card.data.markdown} baseUrl={card.data.baseUrl} /> : <p className="text-sm text-[var(--nimi-text-muted)]">{t('runtimeConfig.recommend.modelCardEmpty')}</p> : null}
    </DesktopRecessedWell>
  );
}
