import { HomeRecessedWell } from '@nimiplatform/home-shell-ui';
import {
  CharacterFirstMeeting, CharacterGuidanceCard, characterGuidance, hasCharacterMeeting,
  CharacterProfileSpecsCard, characterHero, sourceStyleLabel, characterAbout, characterProfileSpecs,
  CharacterVisualGallery, characterGalleryItems, CharacterVoicePreviewButton, stopCharacterVoicePreview,
  ExploreSourceDetail, ExploreSourceAbout, ExploreSourceLifeEvents, ExploreWorldDetail, ExploreWorldPeople, ExploreWorldPeopleMore,
  ExploreWorldSkeleton, ExploreSourceSkeleton, useExploreSearch, worldTimeDisplay,
} from '@nimiplatform/home-shell-ui/explore';
import {
  ExploreWorldReader, ExploreWorldScenes, ExploreWorldStory, SceneLightboxImage,
  WorldSceneViewer, worldArticleContent, worldIllustrations, worldStoryPreview,
  type WorldSceneViewerProps,
} from '@nimiplatform/home-shell-ui/world-reader';
import type { StorefrontDetail } from '@nimiplatform/storefront-ui/core';
import { isPublished, publicationRevision, subscribePublication } from '../shared/publication.js';
import { Button, InlineAlert, LoadingSkeleton, NimiText, StatusBadge } from '@nimiplatform/kit/ui';
import { type ReactNode, useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import type { Realm } from '@nimiplatform/sdk/realm';
import type { RealmModel } from '@nimiplatform/sdk/realm/generated';
import {
  ArrowRight,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Monitor,
} from 'lucide-react';
import { publicStorefrontDirectory } from '../shared/storefront.js';
import { withLocaleQuery } from '../shared/locale.js';
import {
  characterPath,
  loadCharacter,
  loadWorld,
  projectWorld,
  loadWorldRelationships,
  worldPath,
  type CharacterLocation,
  type ExploreLocale,
  type SourceCard,
} from './explore-data.js';
import { ExploreProblem, useExploreTopics } from './explore-catalog.js';
import { useWebWorldFavorites } from './world-favorites.js';
import { isExploreUnavailable, rejectExploreAccess, useExploreSession } from './explore-session.js';
import { publishedCharacterHandoff } from './zhiyu-release.js';

function useExploreRead<T>(read: (signal: AbortSignal) => Promise<T>, enabled = true) {
  const { cache, session, expired } = useExploreSession();
  const [data, setData] = useState<T>();
  const [error, setError] = useState<unknown>();
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    setData(undefined);
    setError(undefined);
    if (expired || !enabled) return;
    const stop = new AbortController();
    const signal = AbortSignal.any([stop.signal, session]);
    read(signal)
      .then((result) => {
        if (!signal.aborted) setData(result);
      })
      .catch((reason) => {
        if (signal.aborted) return;
        if (isExploreUnavailable(reason)) rejectExploreAccess(cache, reason);
        setError(reason);
      });
    return () => stop.abort();
  }, [read, generation, cache, session, expired, enabled]);
  return { data: expired ? undefined : data, error: expired ? session.reason : error, retry: () => setGeneration((n) => n + 1) };
}

function Loading({ locale, cover }: { locale: ExploreLocale; cover?: 'world' | 'character' }) {
  const label = locale === 'zh' ? '正在加载…' : 'Loading…';
  if (!cover) return <LoadingSkeleton lines={3} label={label} />;
  return (
    <div role="status" aria-busy="true">
      <span className="sr-only">{label}</span>
      {cover === 'world' ? <ExploreWorldSkeleton /> : <ExploreSourceSkeleton />}
    </div>
  );
}

type Relation = SourceCard['relation']['state'];

type CharacterActionProps = {
  relation: Relation;
  locale: ExploreLocale;
  sourceRef?: SourceCard['sourceRef'];
};

export function CharacterAction({ renderProfile, ...props }: CharacterActionProps & {
  renderProfile?: (slots: { actions: ReactNode; stickyActions: ReactNode }) => ReactNode;
}) {
  const { relation, sourceRef } = props;
  const [product, setProduct] = useState<StorefrontDetail>();
  useSyncExternalStore(subscribePublication, publicationRevision, publicationRevision);

  useEffect(() => {
    if (!sourceRef || relation === 'unavailable') return;
    const stop = new AbortController();
    publicStorefrontDirectory.detail('zhiyu', stop.signal)
      .then(result => { if (!stop.signal.aborted) setProduct(result); })
      .catch(() => { /* The PC instructions remain available without a published Web release. */ });
    return () => stop.abort();
  }, [relation, sourceRef]);

  const actions = <CharacterActionControl {...props} product={product} />;
  return renderProfile ? renderProfile({
    actions,
    stickyActions: relation === 'unavailable' ? null : <CharacterActionControl {...props} product={product} compact />,
  }) : actions;
}

function CharacterActionControl({ relation, locale, sourceRef, product, compact }: CharacterActionProps & {
  product?: StorefrontDetail;
  compact?: boolean;
}) {
  const zh = locale === 'zh';
  const [expanded, setExpanded] = useState(false);
  const handoff = sourceRef && product && isPublished(product) ? publishedCharacterHandoff(product, sourceRef, locale) : null;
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
        {!compact && relation === 'connected' ? (
          <StatusBadge tone="success">{zh ? '已建立伙伴关系' : 'Connected companion'}</StatusBadge>
        ) : null}
        <a
          className="inline-flex h-9 items-center gap-1.5 rounded-[var(--nimi-radius-full)] bg-[var(--nimi-action-primary-bg)] px-4 text-sm font-semibold text-[var(--nimi-action-primary-text)] transition-opacity hover:opacity-90"
          href={handoff}
          onClick={event => { if (!product || !isPublished(product)) event.preventDefault(); }}
          onAuxClick={event => { if (!product || !isPublished(product)) event.preventDefault(); }}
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
    <div className={compact ? 'relative' : 'max-w-sm space-y-2.5'}>
      <div className="flex flex-wrap items-center justify-end gap-2.5 max-[760px]:justify-start">
        {!compact && relation === 'connected' ? (
          <StatusBadge tone="success">{zh ? '已建立伙伴关系' : 'Connected companion'}</StatusBadge>
        ) : null}
        <Button
          type="button"
          tone="primary"
          size={compact ? 'sm' : 'lg'}
          className={compact ? 'justify-center gap-1.5 px-4' : 'justify-center gap-2 px-5'}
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
        <HomeRecessedWell className={`space-y-3 p-4 text-sm text-[var(--nimi-text-secondary)] ${compact
          ? 'absolute right-0 top-full mt-2 max-h-[60dvh] w-[min(384px,calc(100vw-72px))] overflow-y-auto shadow-lg' : ''}`}>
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
            className="inline-flex items-center gap-1 text-sm font-semibold text-[var(--nimi-status-info-soft-text)] hover:underline"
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
  const navigate = useNavigate();
  const zh = locale === 'zh';
  const read = useCallback(
    (signal: AbortSignal) => loadCharacter(realm, { kind, id, worldId }, signal),
    [realm, kind, id, worldId],
  );
  const { data, error, retry } = useExploreRead(read);
  if (error) return <ExploreProblem error={error} retry={retry} locale={locale} />;
  if (!data) return <Loading locale={locale} cover="character" />;

  const { card, relationships } = data;
  const { assets, external } = card.media;
  const { profile } = data;
  const gallery = characterGalleryItems(assets.portrait, assets.referenceImages, external.referenceImageUrls);
  const avatarMedia = assets.avatar?.delivery ?? assets.portrait?.delivery ?? assets.referenceImage?.delivery;
  const avatarUrl = assets.avatar?.externalUrl ?? external.avatarUrl ?? assets.portrait?.externalUrl ?? external.portraitUrl
    ?? assets.referenceImage?.externalUrl ?? external.referenceImageUrl;
  const meeting = {
    displayName: card.displayName, avatarMedia, avatarUrl,
    interaction: profile.interactionProfile,
    dialogueExemplars: profile.interactionProfile.dialogueExemplars,
  };
  const hasMeeting = hasCharacterMeeting(meeting);
  const guidance = characterGuidance({
    drives: profile.psychology?.drives, boundaries: profile.psychology?.boundaries,
    knowledgeTopics: profile.knowledge?.topics, knowledgeConstraints: profile.knowledge?.constraints,
  });
  const biography = card.characterBiography?.lifeEvents ?? [];
  const about = characterAbout({
    narrative: profile.narrative.summary, entitySummary: data.entitySummary, summary: card.summary,
    role: card.role, profileLine: profile.presentation.profileLine, disposition: profile.psychology?.disposition || card.disposition,
  });
  const specs = characterProfileSpecs({
    ageDescription: profile.identity.ageDescription ?? card.ageDescription,
    speciesDescription: profile.identity.speciesDescription ?? card.speciesDescription,
    bodyDescription: profile.identity.bodyDescription ?? card.bodyDescription,
    lifeStageDescription: profile.identity.lifeStageDescription ?? card.lifeStageDescription,
    interaction: profile.interactionProfile,
  });
  const voice = assets.voiceSample;
  const audio = voice?.delivery?.previewUrl ?? voice?.delivery?.originalUrl ?? voice?.externalUrl ?? external.voiceSampleUrl;
  const hero = characterHero(locale, card.displayName, {
    role: card.role, profileLine: profile.presentation.profileLine, traits: profile.narrative.traits ?? card.traits,
  });
  const tags = [...new Set([...card.traits.map(tag => sourceStyleLabel(tag, locale)), ...card.topics])]
    .filter(tag => !hero.heroTraits.includes(tag));
  const href = worldPath(worldId) + '?lang=' + locale;

  return (
    <article className="char-profile-root @container min-w-0" data-testid="character-source-detail-page" data-source-kind={card.sourceKind}>
      <CharacterAction relation={card.relation.state} sourceRef={card.sourceRef} locale={locale} renderProfile={slots => (
        <ExploreSourceDetail locale={locale} displayName={card.displayName} {...hero} {...slots}
          world={{ name: card.worldName, target: { href, open: () => navigate(href, { state: { exploreOrigin: 'character' } }) } }}
          bannerMedia={assets.profileCover?.delivery ?? data.banner?.bannerMedia ?? assets.referenceImage?.delivery}
          bannerUrl={assets.profileCover?.externalUrl ?? external.profileCoverUrl ?? data.banner?.bannerUrl
            ?? assets.referenceImage?.externalUrl ?? external.referenceImageUrl}
          avatarMedia={avatarMedia} avatarUrl={avatarUrl}
          voiceSample={audio ? { previewUrl: audio, durationSec: voice?.durationSec } : null}
          gallery={gallery.length ? <CharacterVisualGallery locale={locale} characterName={card.displayName} items={gallery} /> : null}
          profile={about.introduction || about.disposition || hasMeeting || biography.length ? <>
            <ExploreSourceAbout locale={locale} name={card.displayName} {...about} />
            {hasMeeting && <CharacterFirstMeeting locale={locale} source={meeting} />}
            <ExploreSourceLifeEvents locale={locale}
              lifeEvents={biography.map(event => ({ ...event, timeLabel: event.periodLabel }))} />
          </> : null}
          dossier={specs || guidance || tags.length || relationships.length ? <>
            {specs && <CharacterProfileSpecsCard locale={locale} specs={specs} />}
            {guidance && <CharacterGuidanceCard locale={locale} guidance={guidance} />}
            {tags.length ? (
              <ul className="flex flex-wrap gap-2" aria-label={zh ? '特征与主题' : 'Traits and topics'}>
                {tags.map(tag => <li key={tag} className="rounded-full bg-[var(--nimi-surface-sunken)] px-3 py-1 text-xs">{tag}</li>)}
              </ul>
            ) : null}
            {relationships.length > 0 ? (
              <section className="space-y-3">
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
              </section>
            ) : null}
          </> : null}
        />
      )} />
    </article>
  );
}

type Sections = RealmModel<'WorldPublicSourceSectionsDto'>;

function WorldCharacters({ realm, worldId, sources, locale, total, reloadWorld }: {
  reloadWorld: () => void;
  realm: Realm;
  worldId: string;
  sources: Sections;
  locale: ExploreLocale;
  total: number;
}) {
  const navigate = useNavigate();
  const { cache, session } = useExploreSession();
  const { key: entry } = useLocation();
  const [restore, setRestore] = useState(() => cache.readWorldPeople(entry, worldId));
  const [term, setTerm] = useState(restore?.term ?? '');
  useEffect(() => stopCharacterVoicePreview, [term]);
  const query = useExploreSearch(term);
  const [result, setResult] = useState({ query: '', pages: sources, total, pageCount: 1 });
  const [more, setMore] = useState(false);
  const [error, setError] = useState<unknown>();
  const [attempt, setAttempt] = useState(0);
  const current = !restore && result.query === term.trim();
  const { pages } = result;

  useEffect(() => {
    if (query !== term.trim()) return;
    if (!restore && result.query === query && !more) return;
    setError(undefined);
    const stop = new AbortController();
    const signal = AbortSignal.any([stop.signal, session]);
    const load = async () => {
      const filters = { limit: 20, ...(query ? { q: query } : {}) };
      const count = restore?.pageCount ?? (more ? result.pageCount + 1 : 1);
      let next = more ? result : { query, pages: sources, total, pageCount: query ? 0 : 1 };
      while (next.pageCount < count) {
        const first = next.pageCount === 0;
        const { charactersNextCursor, personaCharactersNextCursor } = next.pages;
        if (!first && !charactersNextCursor && !personaCharactersNextCursor) break;
        const [wc, pc] = await Promise.all([
          first || charactersNextCursor
            ? realm.worldPublic.worldPublicControllerListWorldCharacterCatalog({
              path: { worldId }, query: { ...filters, ...(!first && charactersNextCursor ? { cursor: charactersNextCursor } : {}) },
            }, { signal }) : null,
          first || personaCharactersNextCursor
            ? realm.worldPublic.worldPublicControllerListPersonaCharacterCatalog({
              path: {}, query: { ...filters, worldId, ...(!first && personaCharactersNextCursor ? { cursor: personaCharactersNextCursor } : {}) },
            }, { signal }) : null,
        ]);
        if (signal.aborted) return;
        next = {
          query, pageCount: next.pageCount + 1,
          total: first ? (wc?.totalCount ?? 0) + (pc?.totalCount ?? 0) : next.total,
          pages: {
            characters: [...(first ? [] : next.pages.characters), ...(wc?.items ?? [])],
            personaCharacters: [...(first ? [] : next.pages.personaCharacters), ...(pc?.items ?? [])],
            charactersNextCursor: wc?.nextCursor ?? null, personaCharactersNextCursor: pc?.nextCursor ?? null,
          },
        };
      }
      cache.writeWorldPeople(entry, worldId, { term, pageCount: next.pageCount });
      setRestore(undefined);
      setMore(false);
      setResult(next);
    };
    load().catch(reason => {
      if (signal.aborted) return;
      if (isExploreUnavailable(reason)) {
        stopCharacterVoicePreview();
        rejectExploreAccess(cache, reason);
      }
      setError(reason);
      setMore(false);
    });
    return () => stop.abort();
  }, [query, term, more, result, restore, realm, worldId, attempt, cache, total, sources, session, entry]);

  if (error && isExploreUnavailable(error)) {
    return <ExploreProblem error={error} locale={locale} retry={reloadWorld} />;
  }
  const people = current ? [...pages.characters, ...pages.personaCharacters] : [];
  const distinct = new Map(people.map(card => [characterPath(card.sourceRef), card]));
  const characters = Array.from(distinct.values(), card => ({
    sourceRef: card.sourceRef, name: card.displayName, bio: card.summary,
    role: card.role, ageDescription: card.ageDescription,
    mediaAssets: card.media.assets, avatarMedia: card.media.assets.avatar?.delivery,
    portraitUrl: card.media.external.portraitUrl, avatarUrl: card.media.external.avatarUrl,
    voiceSampleUrl: card.media.assets.voiceSample?.delivery?.previewUrl
      ?? card.media.assets.voiceSample?.externalUrl ?? card.media.external.voiceSampleUrl,
  }));
  return (
    <ExploreWorldPeople locale={locale} characters={characters}
      total={current ? result.total : undefined} query={term}
      onQueryChange={value => {
        cache.writeWorldPeople(entry, worldId, { term: value, pageCount: result.query === value.trim() ? result.pageCount : 1 });
        setRestore(undefined);
        setMore(false);
        setError(undefined);
        setTerm(value);
      }}
      voice={person => person.voiceSampleUrl ? (
        <CharacterVoicePreviewButton locale={locale} src={person.voiceSampleUrl} characterName={person.name} iconOnly />
      ) : null}
      target={person => {
        const href = characterPath(person.sourceRef) + '?lang=' + locale;
        return { href, open: () => navigate(href, { state: { exploreOrigin: 'world' } }) };
      }}
      empty={error ? null : current ? undefined : <Loading locale={locale} />}
      footer={error ? <ExploreProblem error={error} locale={locale}
        retry={() => { setError(undefined); if (current) setMore(true); else setAttempt(n => n + 1); }} />
        : current && (pages.charactersNextCursor || pages.personaCharactersNextCursor) ? (
          <ExploreWorldPeopleMore locale={locale} loading={more} onLoadMore={() => setMore(true)}
            counts={{ loaded: String(characters.length), total: String(result.total) }} />
        ) : null} />
  );
}

function projectScene(scene: RealmModel<'WorldPublicSceneDto'>) {
  const relatedCharacters = scene.relatedCharacters.map(({ id, displayName, sourceRef, role, media }) => ({
    id, name: displayName, sourceRef, role,
    avatarMedia: media.assets.avatar?.delivery ?? media.assets.portrait?.delivery ?? media.assets.referenceImage?.delivery,
    avatarUrl: media.assets.avatar?.externalUrl ?? media.external.avatarUrl ?? media.assets.portrait?.externalUrl
      ?? media.external.portraitUrl ?? media.assets.referenceImage?.externalUrl ?? media.external.referenceImageUrl,
  }));
  return {
    id: scene.sceneId, name: scene.name, description: scene.summary,
    spatial: scene.spatial, media: scene.media, activeEntities: scene.activeEntities, relatedCharacters,
    relatedEvents: scene.relatedEvents.map(event => ({
      id: event.eventId, title: event.title, time: event.timestamp?.trim() || event.startsAt?.trim() || '',
      description: event.summary ?? '',
    })),
    relatedResources: scene.relatedResources.map(resource => {
      const references = [resource.id, ...resource.entityRefs, ...resource.eventRefs];
      if (resource.title && !references.includes(resource.title)) return resource;
      const character = relatedCharacters.find(item => references.includes(item.id)
        || (item.sourceRef.kind === 'worldCharacter' && references.includes(item.sourceRef.worldEntityRef.entityId)));
      const entity = scene.activeEntities.find(item => references.includes(item.id));
      const event = scene.relatedEvents.find(item => references.includes(item.eventId));
      return { ...resource, title: character?.name || entity?.label || event?.title || '' };
    }),
  };
}

function SceneReading({ realm, worldId, locale, viewer }: {
  realm: Realm;
  worldId: string;
  locale: ExploreLocale;
  viewer: WorldSceneViewerProps<ReturnType<typeof projectScene>['relatedCharacters'][number]>;
}) {
  const navigate = useNavigate();
  const sceneId = viewer.scene.id;
  const read = useCallback(async (signal: AbortSignal) => {
    const detail = await realm.worldPublic.worldPublicControllerGetWorldScene({ path: { worldId, sceneId } }, { signal });
    if (detail.worldId !== worldId || detail.sceneId !== sceneId) throw new Error('Unexpected world scene');
    return projectScene(detail);
  }, [realm, worldId, sceneId]);
  const { data, error, retry } = useExploreRead(read, viewer.open);
  const current = data?.id === sceneId ? data : undefined;
  return (
    <WorldSceneViewer {...viewer} locale={locale} scene={current ?? viewer.scene}
      status={error ? <ExploreProblem error={error} retry={retry} locale={locale} />
        : current ? null : <Loading locale={locale} />}
      characterTarget={character => {
        const href = characterPath(character.sourceRef) + '?lang=' + locale;
        return { href, open: () => navigate(href, { state: { exploreOrigin: 'world' } }) };
      }}
      renderImage={(scene, id) => (
        <SceneLightboxImage locale={locale} sceneName={scene.name}
          asset={error ? null : current ? current.media.find(asset => asset.id === id) ?? null : undefined} />
      )} />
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
  readerNavigation,
  accountId,
  realm,
  worldId,
  locale,
}: {
  readerNavigation?: ReactNode;
  accountId: string;
  realm: Realm;
  worldId: string;
  locale: ExploreLocale;
}) {
  const zh = locale === 'zh';
  const location = useLocation();
  const navigate = useNavigate();
  const saved = useWebWorldFavorites(accountId);
  const [saveFailed, setSaveFailed] = useState(false);
  const [networkOpen, setNetworkOpen] = useState(false);
  const read = useCallback((signal: AbortSignal) => loadWorld(realm, worldId, signal), [realm, worldId]);
  const { data, error, retry } = useExploreRead(read);
  const { topics } = useExploreTopics(realm, !error);
  const reading = new URLSearchParams(location.search).get('view') === 'reader';
  if (error || !data) {
    const status = error ? <ExploreProblem error={error} retry={retry} locale={locale} /> : <Loading locale={locale} cover="world" />;
    return reading ? <div className="space-y-4 p-6">{readerNavigation}{status}</div> : status;
  }

  const { world, sources } = data;
  const projected = projectWorld(world);
  const { story, sections } = worldArticleContent(
    { name: world.name, setting: world.setting, tagline: world.tagline, description: world.summary },
    {
      operationRules: world.rules.map(value => ({ value })),
      powerSystems: world.systems.map(system => ({
        name: system.name, description: system.summary, rules: system.principles,
      })),
    },
    {
      items: world.timeline.map((event, index) => ({
        id: event.eventId, timelineSeq: event.sequence ?? index + 1, title: event.title,
        time: event.timestamp?.trim() || event.startsAt?.trim() || '', summary: event.summary,
      })),
    },
  );
  if (reading) {
    return (
      <ExploreWorldReader locale={locale} title={world.name} eraLabel={world.era?.trim()} story={story} sections={sections}
        storageKey="nimi.web.world-reader.preferences.v1" navigation={readerNavigation} />
    );
  }
  const illustrations = worldIllustrations({
    mediaAssets: world.media.assets.highlights,
    externalRefs: world.media.external.highlightUrls.map(uri => ({ kind: 'highlight', uri, refId: uri })),
  });
  const sharedSceneMediaKeys = new Set([
    ...[world.media.assets.banner, world.media.assets.hero, world.media.assets.icon].flatMap(asset => [
      asset?.id, asset?.delivery?.resourceId, asset?.externalUrl,
    ]),
    world.media.external.bannerUrl, world.media.external.heroUrl, world.media.external.iconUrl,
    ...illustrations.flatMap(item => [item.id, item.delivery?.resourceId, item.url]),
  ].filter((key): key is string => Boolean(key)));
  const preview = worldStoryPreview(world.summary, world.setting, world.systems.map(system => system.summary));
  const hasReading = Boolean(story || sections.length);
  const peopleTotal = world.stats.characterCount + world.stats.personaCharacterCount;
  const time = world.time.mode === 'static' ? world.time : {
    mode: world.time.mode, currentLabel: world.time.currentWorldTimeDisplay || world.time.currentWorldTime,
  };
  const readWorld = () => navigate({ search: '?lang=' + locale + '&view=reader' }, { state: { exploreOrigin: 'world' } });
  return (
    <ExploreWorldDetail locale={locale} world={{ ...projected, bannerMedia: projected.heroMedia }}
      topics={topics} metaLine={worldTimeDisplay(time, locale, world.era)}
      summary={world.summary} peopleTotal={peopleTotal} sceneTotal={world.scenes.length || world.stats.sceneCount}
      onReadWorld={hasReading ? readWorld : undefined}
      follow={saved.error ? undefined : {
        followed: saved.set.has(worldId),
        onToggle: () => {
          try {
            saved.toggle(worldId);
            setSaveFailed(false);
          } catch {
            setSaveFailed(true);
          }
        },
      }}
      notice={saveFailed ? <InlineAlert tone="danger">
        {zh ? '未能更新此浏览器中的收藏，请重试。' : 'Could not update favorites in this browser. Please try again.'}
      </InlineAlert> : null}
      people={<WorldCharacters realm={realm} worldId={worldId} sources={sources} locale={locale} total={peopleTotal} reloadWorld={retry} />}>
      <ExploreWorldStory locale={locale} worldName={world.name} {...preview} hasReading={hasReading}
        illustrations={illustrations} onReadWorld={readWorld} />
      <ExploreWorldScenes locale={locale} scenes={world.scenes.map(projectScene)} sharedMediaKeys={sharedSceneMediaKeys}
        renderViewer={viewer => <SceneReading realm={realm} worldId={worldId} locale={locale} viewer={viewer} />} />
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

    </ExploreWorldDetail>
  );
}
