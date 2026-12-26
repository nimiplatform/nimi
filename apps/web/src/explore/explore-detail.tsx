import { HomeRecessedWell } from '@nimiplatform/home-shell-ui';
import { Button, InlineAlert, NimiText, StatusBadge } from '@nimiplatform/kit/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { Realm } from '@nimiplatform/sdk/realm';
import type { RealmModel } from '@nimiplatform/sdk/realm/generated';
import {
  ArrowRight,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Monitor,
  Square,
  Volume2,
} from 'lucide-react';
import { publicStorefrontDirectory } from '../shared/storefront.js';
import { withLocaleQuery } from '../shared/locale.js';
import {
  characterPath,
  loadCharacter,
  loadWorld,
  loadWorldRelationships,
  worldPath,
  type CharacterLocation,
  type ExploreLocale,
  type SourceCard,
} from './explore-data.js';
import { ExploreImage, ExploreProblem } from './explore-catalog.js';
import { publishedCharacterHandoff } from './zhiyu-release.js';

function useExploreRead<T>(read: (signal: AbortSignal) => Promise<T>) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<unknown>();
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    const stop = new AbortController();
    setData(undefined);
    setError(undefined);
    read(stop.signal)
      .then((result) => {
        if (!stop.signal.aborted) setData(result);
      })
      .catch((reason) => {
        if (!stop.signal.aborted) setError(reason);
      });
    return () => stop.abort();
  }, [read, generation]);
  return { data, error, retry: () => setGeneration((n) => n + 1) };
}

function Loading({ locale }: { locale: ExploreLocale }) {
  return (
    <p className="text-xs text-[var(--nimi-text-muted)]" role="status">
      {locale === 'zh' ? '正在加载…' : 'Loading…'}
    </p>
  );
}

function VoicePreviewPlayer({ src, locale }: { src: string; locale: ExploreLocale }) {
  const zh = locale === 'zh';
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    return () => {
      audioRef.current?.pause();
      audioRef.current = null;
    };
  }, [src]);

  function toggle() {
    setFailed(false);
    if (playing && audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
      setPlaying(false);
      return;
    }
    if (!audioRef.current) {
      const audio = new Audio(src);
      audio.preload = 'none';
      audio.addEventListener('ended', () => setPlaying(false));
      audio.addEventListener('error', () => {
        setPlaying(false);
        setFailed(true);
      });
      audioRef.current = audio;
    }
    void audioRef.current
      .play()
      .then(() => setPlaying(true))
      .catch(() => {
        setPlaying(false);
        setFailed(true);
      });
  }

  return (
    <div className="space-y-2">
      <Button type="button" tone="secondary" size="sm" onClick={toggle}>
        {playing ? <Square size={14} aria-hidden="true" /> : <Volume2 size={15} aria-hidden="true" />}
        <span>{playing ? (zh ? '停止试听' : 'Stop voice sample') : zh ? '试听声音' : 'Play voice sample'}</span>
      </Button>
      {failed ? (
        <InlineAlert tone="danger">
          {zh ? '语音片段暂时无法播放，请重试。' : 'Voice sample could not be played. Try again.'}
        </InlineAlert>
      ) : null}
    </div>
  );
}

type Relation = SourceCard['relation']['state'];

export function CharacterAction({
  relation,
  locale,
  sourceRef,
  initialHandoff = null,
}: {
  relation: Relation;
  locale: ExploreLocale;
  sourceRef?: SourceCard['sourceRef'];
  initialHandoff?: string | null;
}) {
  const zh = locale === 'zh';
  const [expanded, setExpanded] = useState(false);
  const [handoff, setHandoff] = useState<string | null>(initialHandoff);

  useEffect(() => {
    if (initialHandoff !== null) {
      setHandoff(initialHandoff);
      return;
    }
    setHandoff(null);
    if (!sourceRef || relation === 'unavailable') return;
    const stop = new AbortController();
    publicStorefrontDirectory
      .detail('zhiyu', stop.signal)
      .then((product) => {
        if (!stop.signal.aborted) {
          setHandoff(publishedCharacterHandoff(product, sourceRef, locale));
        }
      })
      .catch(() => {
        /* Fallback to honest static PC Nimi instructions when Zhiyu Web is not published. */
      });
    return () => stop.abort();
  }, [initialHandoff, locale, relation, sourceRef]);

  if (relation === 'unavailable') {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge tone="neutral">
          {zh ? '暂不可建立伙伴关系' : 'Unavailable as a companion'}
        </StatusBadge>
      </div>
    );
  }

  if (handoff) {
    return (
      <div className="flex flex-wrap items-center gap-2.5">
        {relation === 'connected' ? (
          <StatusBadge tone="success">{zh ? '已建立伙伴关系' : 'Connected companion'}</StatusBadge>
        ) : null}
        <a
          className="inline-flex h-9 items-center gap-1.5 rounded-[var(--nimi-radius-full)] bg-[var(--nimi-action-primary-bg)] px-4 text-sm font-semibold text-[var(--nimi-action-primary-text)] transition-opacity hover:opacity-90"
          href={handoff}
          target="_blank"
          rel="noopener noreferrer"
        >
          <span>
            {relation === 'connected'
              ? zh
                ? '在织羽网页版查看'
                : 'View in Zhiyu Web'
              : zh
                ? '在织羽网页版认识 TA'
                : 'Meet in Zhiyu Web'}
          </span>
          <ArrowUpRight size={15} aria-hidden="true" />
        </a>
      </div>
    );
  }

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center gap-2.5">
        {relation === 'connected' ? (
          <StatusBadge tone="success">{zh ? '已建立伙伴关系' : 'Connected companion'}</StatusBadge>
        ) : null}
        <Button
          type="button"
          tone="secondary"
          size="sm"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          <Monitor size={15} aria-hidden="true" />
          <span>
            {relation === 'connected'
              ? zh
                ? '在电脑端 Home 查看'
                : 'View in Home on PC'
              : zh
                ? '在电脑端添加为伙伴'
                : 'Add companion on PC'}
          </span>
          {expanded ? (
            <ChevronDown size={14} aria-hidden="true" />
          ) : (
            <ChevronRight size={14} aria-hidden="true" />
          )}
        </Button>
      </div>

      {expanded ? (
        <HomeRecessedWell className="space-y-3 p-4 text-sm text-[var(--nimi-text-secondary)]">
          <ol className="list-decimal space-y-1.5 pl-5">
            <li>
              {zh
                ? '在主电脑上打开 Nimi Home，确认登录的是当前 Nimi 账号。'
                : 'Open Nimi Home on your primary PC signed in with this Nimi account.'}
            </li>
            <li>
              {zh
                ? '打开「探索」，找到这个世界和角色。'
                : 'Open Explore and find this world and character.'}
            </li>
            <li>
              {relation === 'connected'
                ? zh
                  ? '选择「打开伙伴」，继续你们的对话。'
                  : 'Open the companion to continue your conversation.'
                : zh
                  ? '核对角色档案后，选择「添加为伙伴」。'
                  : 'Review the profile and add the character as a companion.'}
            </li>
          </ol>
          <Link
            className="inline-flex items-center gap-1 text-sm font-semibold text-[var(--nimi-action-primary-bg)] hover:underline"
            to={withLocaleQuery('/account/download', locale)}
          >
            <span>{zh ? '下载 Nimi' : 'Download Nimi'}</span>
            <ArrowUpRight size={14} aria-hidden="true" />
          </Link>
        </HomeRecessedWell>
      ) : null}
    </div>
  );
}

export function ExploreCharacter({
  realm,
  location,
  locale,
}: {
  realm: Realm;
  location: CharacterLocation;
  locale: ExploreLocale;
}) {
  const { kind, id, worldId } = location;
  const zh = locale === 'zh';
  const read = useCallback(
    (signal: AbortSignal) => loadCharacter(realm, { kind, id, worldId }, signal),
    [realm, kind, id, worldId],
  );
  const { data, error, retry } = useExploreRead(read);
  if (error) return <ExploreProblem error={error} retry={retry} locale={locale} />;
  if (!data) return <Loading locale={locale} />;

  const { card, relationships } = data;
  const portrait = card.media.assets.portrait ?? card.media.assets.avatar;
  const biography = card.characterBiography?.lifeEvents ?? [];
  const paragraphs = [
    ...new Set([data.narrative, data.entitySummary].filter((p) => p && p.trim() && p !== card.summary)),
  ];
  const voice = card.media.assets.voiceSample;
  const audio = voice?.delivery?.originalUrl ?? voice?.externalUrl ?? card.media.external.voiceSampleUrl;
  const tags = [...new Set([...card.traits, ...card.topics])];

  return (
    <article className="space-y-6">
      <div className="grid grid-cols-1 gap-6 md:grid-cols-[240px_minmax(0,1fr)]">
        <div className="aspect-[4/5] w-full max-w-[260px] overflow-hidden rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-sunken)]">
          <ExploreImage
            delivery={portrait?.delivery}
            url={portrait?.externalUrl ?? card.media.external.portraitUrl ?? card.media.external.avatarUrl}
          />
        </div>

        <div className="space-y-3">
          <Link
            className="inline-flex items-center gap-1 text-sm font-semibold text-[var(--nimi-action-primary-bg)] hover:underline"
            state={{ fromExplore: true }}
            to={`${worldPath(worldId)}?lang=${locale}`}
          >
            <span>{card.worldName}</span>
            <ArrowUpRight size={14} aria-hidden="true" />
          </Link>
          <h1 className="text-2xl font-bold tracking-tight text-[var(--nimi-text-primary)]">
            {card.displayName}
          </h1>
          {card.role ? (
            <NimiText as="p" role="caption">
              {card.role}
            </NimiText>
          ) : null}
          {card.summary ? (
            <p className="text-sm leading-relaxed text-[var(--nimi-text-secondary)]">{card.summary}</p>
          ) : null}
          <div className="pt-1">
            <CharacterAction
              relation={card.relation.state}
              sourceRef={card.sourceRef}
              locale={locale}
            />
          </div>
        </div>
      </div>

      {paragraphs.length > 0 ? (
        <HomeRecessedWell className="space-y-2.5 p-5">
          <h2 className="text-base font-semibold text-[var(--nimi-text-primary)]">
            {zh ? '角色档案' : 'Character profile'}
          </h2>
          {paragraphs.map((paragraph) => (
            <p key={paragraph} className="text-sm leading-relaxed text-[var(--nimi-text-secondary)]">
              {paragraph}
            </p>
          ))}
        </HomeRecessedWell>
      ) : null}

      {tags.length > 0 ? (
        <ul
          className="flex flex-wrap gap-2"
          aria-label={zh ? '特征与主题' : 'Traits and topics'}
        >
          {tags.map((tag) => (
            <li
              key={tag}
              className="rounded-[var(--nimi-radius-full)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-sunken)] px-3 py-1 text-xs font-medium text-[var(--nimi-text-secondary)]"
            >
              {tag}
            </li>
          ))}
        </ul>
      ) : null}

      {audio ? (
        <HomeRecessedWell className="space-y-2.5 p-5">
          <h2 className="text-base font-semibold text-[var(--nimi-text-primary)]">
            {zh ? '声音' : 'Voice sample'}
          </h2>
          <VoicePreviewPlayer src={audio} locale={locale} />
        </HomeRecessedWell>
      ) : null}

      {biography.length > 0 ? (
        <HomeRecessedWell className="space-y-3 p-5">
          <h2 className="text-base font-semibold text-[var(--nimi-text-primary)]">
            {zh ? '生平' : 'Biography'}
          </h2>
          <ol className="space-y-3">
            {biography.map((event) => (
              <li
                key={event.id}
                className="border-b border-[var(--nimi-border-subtle)] pb-3 last:border-b-0 last:pb-0"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <strong className="text-sm font-semibold text-[var(--nimi-text-primary)]">
                    {event.title}
                  </strong>
                  {event.periodLabel ? (
                    <small className="text-xs text-[var(--nimi-text-muted)]">{event.periodLabel}</small>
                  ) : null}
                </div>
                {event.summary ? (
                  <p className="mt-1 text-sm leading-relaxed text-[var(--nimi-text-secondary)]">
                    {event.summary}
                  </p>
                ) : null}
              </li>
            ))}
          </ol>
        </HomeRecessedWell>
      ) : null}

      {relationships.length > 0 ? (
        <HomeRecessedWell className="space-y-3 p-5">
          <h2 className="text-base font-semibold text-[var(--nimi-text-primary)]">
            {zh ? '关系' : 'Relationships'}
          </h2>
          <ul className="space-y-3">
            {relationships.map((row) => (
              <li
                key={row.id}
                className="border-b border-[var(--nimi-border-subtle)] pb-3 last:border-b-0 last:pb-0"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <strong className="text-sm font-semibold text-[var(--nimi-text-primary)]">
                    {row.name}
                  </strong>
                  <small className="text-xs text-[var(--nimi-text-muted)]">{row.type}</small>
                </div>
                {row.summary ? (
                  <p className="mt-1 text-sm leading-relaxed text-[var(--nimi-text-secondary)]">
                    {row.summary}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        </HomeRecessedWell>
      ) : null}
    </article>
  );
}

type Sections = RealmModel<'WorldPublicSourceSectionsDto'>;

function WorldCharacters({
  realm,
  worldId,
  sources,
  locale,
}: {
  realm: Realm;
  worldId: string;
  sources: Sections;
  locale: ExploreLocale;
}) {
  const [pages, setPages] = useState(sources);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<unknown>();
  const zh = locale === 'zh';

  useEffect(() => {
    setPages(sources);
  }, [sources]);

  useEffect(() => {
    if (!more) return;
    const stop = new AbortController();
    const load = async () => {
      const path = { worldId };
      const opts = { signal: stop.signal };
      const [wc, pc] = await Promise.all([
        pages.charactersNextCursor
          ? realm.worldPublic.worldPublicControllerListWorldCharacterCatalog(
              { path, query: { cursor: pages.charactersNextCursor } },
              opts,
            )
          : null,
        pages.personaCharactersNextCursor
          ? realm.worldPublic.worldPublicControllerListPersonaCharacterCatalog(
              { path: {}, query: { worldId, cursor: pages.personaCharactersNextCursor } },
              opts,
            )
          : null,
      ]);
      if (!stop.signal.aborted) {
        setMore(false);
        setPages({
          characters: [...pages.characters, ...(wc?.items ?? [])],
          personaCharacters: [...pages.personaCharacters, ...(pc?.items ?? [])],
          charactersNextCursor: wc?.nextCursor ?? null,
          personaCharactersNextCursor: pc?.nextCursor ?? null,
        });
      }
    };
    load().catch((reason) => {
      if (!stop.signal.aborted) {
        setError(reason);
        setMore(false);
      }
    });
    return () => stop.abort();
  }, [more, pages, realm, worldId]);

  function next() {
    setError(undefined);
    setMore(true);
  }

  const allCards = [...pages.characters, ...pages.personaCharacters];

  return (
    <HomeRecessedWell className="space-y-3 p-5">
      <h2 className="text-base font-semibold text-[var(--nimi-text-primary)]">
        {zh ? '世界中的角色' : 'Characters in this world'}
      </h2>
      {allCards.length > 0 ? (
        <ul className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          {allCards.map((card) => (
            <li key={characterPath(card.sourceRef)}>
              <Link
                state={{ fromExplore: true }}
                to={`${characterPath(card.sourceRef)}?lang=${locale}`}
                className="flex items-center gap-3 rounded-[var(--nimi-radius-sm)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] p-2.5 transition-colors hover:border-[var(--nimi-border-strong)]"
              >
                <span className="h-10 w-10 shrink-0 overflow-hidden rounded-full border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-sunken)]">
                  <ExploreImage
                    delivery={card.media.assets.avatar?.delivery}
                    url={card.media.assets.avatar?.externalUrl ?? card.media.external.avatarUrl}
                  />
                </span>
                <span className="min-w-0 flex-1 truncate text-sm font-medium text-[var(--nimi-text-primary)]">
                  {card.displayName}
                </span>
                <ChevronRight size={15} className="shrink-0 text-[var(--nimi-text-muted)]" aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <NimiText as="p" role="caption">
          {zh ? '还没有公开角色。' : 'No public characters yet.'}
        </NimiText>
      )}
      {error != null ? (
        <ExploreProblem error={error} locale={locale} retry={next} />
      ) : more ? (
        <Loading locale={locale} />
      ) : pages.charactersNextCursor || pages.personaCharactersNextCursor ? (
        <Button type="button" tone="secondary" size="sm" onClick={next}>
          {zh ? '加载更多角色' : 'Load more characters'}
        </Button>
      ) : null}
    </HomeRecessedWell>
  );
}

function SceneReading({
  realm,
  worldId,
  sceneId,
  locale,
}: {
  realm: Realm;
  worldId: string;
  sceneId: string;
  locale: ExploreLocale;
}) {
  const read = useCallback(
    (signal: AbortSignal) =>
      realm.worldPublic.worldPublicControllerGetWorldScene({ path: { worldId, sceneId } }, { signal }),
    [realm, worldId, sceneId],
  );
  const { data, error, retry } = useExploreRead(read);
  if (error) return <ExploreProblem error={error} retry={retry} locale={locale} />;
  if (!data) return <Loading locale={locale} />;
  const asset = data.media[0];

  return (
    <div className="space-y-3 border-t border-[var(--nimi-border-subtle)] pt-3 text-sm text-[var(--nimi-text-secondary)]">
      {asset ? (
        <div className="aspect-[16/9] max-w-xl overflow-hidden rounded-[var(--nimi-radius-sm)] bg-[var(--nimi-surface-sunken)]">
          <ExploreImage world delivery={asset.delivery} url={asset.externalUrl} />
        </div>
      ) : null}
      {data.summary ? <p className="leading-relaxed">{data.summary}</p> : null}
      {data.activeEntities.length > 0 ? (
        <ul className="list-disc space-y-1 pl-5">
          {data.activeEntities.map((entity) => (
            <li key={entity.id}>
              {entity.label ?? entity.kind}
              {entity.summary ? ` · ${entity.summary}` : ''}
            </li>
          ))}
        </ul>
      ) : null}
      {data.relatedCharacters.length > 0 ? (
        <ul className="flex flex-wrap gap-2">
          {data.relatedCharacters.map((character) => (
            <li key={characterPath(character.sourceRef)}>
              <Link
                state={{ fromExplore: true }}
                to={`${characterPath(character.sourceRef)}?lang=${locale}`}
                className="inline-flex items-center rounded-[var(--nimi-radius-full)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] px-3 py-1 text-xs font-medium text-[var(--nimi-action-primary-bg)] hover:underline"
              >
                {character.displayName}
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
      {data.relatedEvents.length > 0 ? (
        <details className="rounded-[var(--nimi-radius-sm)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] p-3">
          <summary className="cursor-pointer font-medium text-[var(--nimi-text-primary)]">
            {locale === 'zh' ? '相关事件' : 'Related events'}
          </summary>
          <ul className="mt-2 space-y-2">
            {data.relatedEvents.map((event) => (
              <li key={event.eventId}>
                <strong className="text-[var(--nimi-text-primary)]">{event.title}</strong>
                {event.summary ? <p className="mt-0.5 text-xs">{event.summary}</p> : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {data.relatedResources.length > 0 ? (
        <details className="rounded-[var(--nimi-radius-sm)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] p-3">
          <summary className="cursor-pointer font-medium text-[var(--nimi-text-primary)]">
            {locale === 'zh' ? '相关资料' : 'Related material'}
          </summary>
          <ul className="mt-2 space-y-2">
            {data.relatedResources.map((resource) => (
              <li key={`${resource.kind}:${resource.id}`}>
                <strong className="text-[var(--nimi-text-primary)]">{resource.title}</strong>
                {resource.summary ? <p className="mt-0.5 text-xs">{resource.summary}</p> : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

function WorldRelationships({
  realm,
  worldId,
  locale,
}: {
  realm: Realm;
  worldId: string;
  locale: ExploreLocale;
}) {
  const zh = locale === 'zh';
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const after = cursors.at(-1) ?? null;
  const read = useCallback(
    (signal: AbortSignal) => loadWorldRelationships(realm, worldId, after, signal),
    [realm, worldId, after],
  );
  const { data, error, retry } = useExploreRead(read);
  if (error) return <ExploreProblem error={error} retry={retry} locale={locale} />;
  if (!data) return <Loading locale={locale} />;

  return (
    <div className="space-y-3 border-t border-[var(--nimi-border-subtle)] pt-3">
      {data.items.length > 0 ? (
        <ul className="space-y-2.5">
          {data.items.map((edge) => (
            <li
              key={edge.id}
              className="border-b border-[var(--nimi-border-subtle)] pb-2.5 last:border-b-0 last:pb-0"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <strong className="inline-flex flex-wrap items-center gap-1.5 text-sm font-semibold text-[var(--nimi-text-primary)]">
                  <span>{edge.from ?? (zh ? '未公开的实体' : 'Unlisted entity')}</span>
                  <ArrowRight size={14} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-[var(--nimi-text-muted)]" />
                  <span>{edge.to ?? (zh ? '未公开的实体' : 'Unlisted entity')}</span>
                </strong>
                <small className="text-xs text-[var(--nimi-text-muted)]">{edge.type}</small>
              </div>
              {edge.summary ? (
                <p className="mt-1 text-sm text-[var(--nimi-text-secondary)]">{edge.summary}</p>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <NimiText as="p" role="caption">
          {zh ? '没有公开的关系。' : 'No public relationships.'}
        </NimiText>
      )}
      {cursors.length > 1 || data.next ? (
        <div className="flex items-center gap-2">
          {cursors.length > 1 ? (
            <Button
              type="button"
              tone="secondary"
              size="sm"
              onClick={() => setCursors((prev) => prev.slice(0, -1))}
            >
              {zh ? '上一页' : 'Previous'}
            </Button>
          ) : null}
          {data.next ? (
            <Button
              type="button"
              tone="secondary"
              size="sm"
              onClick={() => setCursors((prev) => [...prev, data.next])}
            >
              {zh ? '下一页' : 'Next'}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function ExploreWorld({
  realm,
  worldId,
  locale,
}: {
  realm: Realm;
  worldId: string;
  locale: ExploreLocale;
}) {
  const zh = locale === 'zh';
  const [sceneId, setSceneId] = useState<string>();
  const [networkOpen, setNetworkOpen] = useState(false);
  const read = useCallback((signal: AbortSignal) => loadWorld(realm, worldId, signal), [realm, worldId]);
  const { data, error, retry } = useExploreRead(read);
  if (error) return <ExploreProblem error={error} retry={retry} locale={locale} />;
  if (!data) return <Loading locale={locale} />;

  const { world, sources } = data;
  const cover = world.media.assets.hero ?? world.media.assets.banner;

  return (
    <article className="space-y-6">
      <header className="space-y-4">
        <div className="aspect-[21/9] w-full overflow-hidden rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-sunken)]">
          <ExploreImage
            world
            delivery={cover?.delivery}
            url={cover?.externalUrl ?? world.media.external.heroUrl ?? world.media.external.bannerUrl}
          />
        </div>
        <div className="space-y-1.5">
          {world.genre || world.era ? (
            <span className="text-xs font-medium text-[var(--nimi-text-muted)]">
              {[world.genre, world.era].filter(Boolean).join(' · ')}
            </span>
          ) : null}
          <h1 className="text-2xl font-bold tracking-tight text-[var(--nimi-text-primary)]">
            {world.name}
          </h1>
          {world.summary ? (
            <p className="text-sm leading-relaxed text-[var(--nimi-text-secondary)]">{world.summary}</p>
          ) : null}
        </div>
      </header>

      {world.setting && world.setting !== world.summary ? (
        <HomeRecessedWell className="space-y-2 p-5">
          <h2 className="text-base font-semibold text-[var(--nimi-text-primary)]">
            {zh ? '世界设定' : 'Setting'}
          </h2>
          <p className="text-sm leading-relaxed text-[var(--nimi-text-secondary)]">{world.setting}</p>
        </HomeRecessedWell>
      ) : null}

      {world.themes.length > 0 ? (
        <ul className="flex flex-wrap gap-2" aria-label={zh ? '主题' : 'Themes'}>
          {world.themes.map((theme) => (
            <li
              key={theme}
              className="rounded-[var(--nimi-radius-full)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-sunken)] px-3 py-1 text-xs font-medium text-[var(--nimi-text-secondary)]"
            >
              {theme}
            </li>
          ))}
        </ul>
      ) : null}

      <WorldCharacters realm={realm} worldId={worldId} sources={sources} locale={locale} />

      {world.stats.relationshipCount > 0 ? (
        <HomeRecessedWell className="space-y-3 p-5">
          <button
            type="button"
            aria-expanded={networkOpen}
            onClick={() => setNetworkOpen((value) => !value)}
            className="flex w-full items-center justify-between text-left text-base font-semibold text-[var(--nimi-text-primary)]"
          >
            <span>
              {zh ? '关系网' : 'Relationships'} ({world.stats.relationshipCount})
            </span>
            {networkOpen ? (
              <ChevronDown size={16} aria-hidden="true" />
            ) : (
              <ChevronRight size={16} aria-hidden="true" />
            )}
          </button>
          {networkOpen ? <WorldRelationships realm={realm} worldId={worldId} locale={locale} /> : null}
        </HomeRecessedWell>
      ) : null}

      {world.scenes.length > 0 ? (
        <HomeRecessedWell className="space-y-3 p-5">
          <h2 className="text-base font-semibold text-[var(--nimi-text-primary)]">
            {zh ? '场景' : 'Scenes'}
          </h2>
          <div className="space-y-2">
            {world.scenes.map((scene) => {
              const open = scene.sceneId === sceneId;
              return (
                <div
                  key={scene.sceneId}
                  className="rounded-[var(--nimi-radius-sm)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] p-3.5"
                >
                  <button
                    type="button"
                    aria-expanded={open}
                    onClick={() => setSceneId(open ? undefined : scene.sceneId)}
                    className="flex w-full items-center justify-between text-left text-sm font-semibold text-[var(--nimi-text-primary)]"
                  >
                    <span>{scene.name}</span>
                    {open ? (
                      <ChevronDown size={15} aria-hidden="true" />
                    ) : (
                      <ChevronRight size={15} aria-hidden="true" />
                    )}
                  </button>
                  {open ? (
                    <div className="mt-3">
                      <SceneReading realm={realm} worldId={worldId} sceneId={scene.sceneId} locale={locale} />
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </HomeRecessedWell>
      ) : null}

      {world.timeline.length > 0 ? (
        <HomeRecessedWell className="space-y-3 p-5">
          <h2 className="text-base font-semibold text-[var(--nimi-text-primary)]">
            {zh ? '时间线' : 'Timeline'}
          </h2>
          <ol className="space-y-3">
            {world.timeline.map((event) => (
              <li
                key={event.eventId}
                className="border-b border-[var(--nimi-border-subtle)] pb-3 last:border-b-0 last:pb-0"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <strong className="text-sm font-semibold text-[var(--nimi-text-primary)]">
                    {event.title}
                  </strong>
                  {event.timestamp ? (
                    <small className="text-xs text-[var(--nimi-text-muted)]">{event.timestamp}</small>
                  ) : null}
                </div>
                {event.summary ? (
                  <p className="mt-1 text-sm text-[var(--nimi-text-secondary)]">{event.summary}</p>
                ) : null}
              </li>
            ))}
          </ol>
        </HomeRecessedWell>
      ) : null}

      {world.rules.length > 0 ? (
        <HomeRecessedWell className="space-y-2.5 p-5">
          <h2 className="text-base font-semibold text-[var(--nimi-text-primary)]">
            {zh ? '世界规则' : 'World rules'}
          </h2>
          <ul className="list-disc space-y-1.5 pl-5 text-sm text-[var(--nimi-text-secondary)]">
            {world.rules.map((rule, index) => (
              <li key={index}>{rule}</li>
            ))}
          </ul>
        </HomeRecessedWell>
      ) : null}

      {world.systems.length > 0 ? (
        <HomeRecessedWell className="space-y-4 p-5">
          <h2 className="text-base font-semibold text-[var(--nimi-text-primary)]">
            {zh ? '体系' : 'Systems'}
          </h2>
          {world.systems.map((system) => (
            <div key={system.systemId} className="space-y-1.5">
              <h3 className="text-sm font-semibold text-[var(--nimi-text-primary)]">{system.name}</h3>
              {system.summary ? (
                <p className="text-sm text-[var(--nimi-text-secondary)]">{system.summary}</p>
              ) : null}
              {system.principles.length > 0 ? (
                <ul className="list-disc space-y-1 pl-5 text-xs text-[var(--nimi-text-secondary)]">
                  {system.principles.map((principle, index) => (
                    <li key={index}>{principle}</li>
                  ))}
                </ul>
              ) : null}
            </div>
          ))}
        </HomeRecessedWell>
      ) : null}
    </article>
  );
}
