import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Blocks,
  Cpu,
  FolderLock,
  Layers3,
  ShieldCheck,
  Sparkles,
  Volume2,
} from 'lucide-react';
import { useLocation, useParams } from 'react-router-dom';
import { withLocaleQuery } from '../landing/config/landing-links.js';
import { useHeroDemoSession } from '../landing/components/hero-demo-context.js';
import { HeroDemoSessionProvider } from '../landing/components/hero-demo-session.js';
import { HomeCompanionBento } from '../landing/components/story/home-companion-bento.js';
import { StoryHome } from '../landing/components/story/story-home.js';
import { StoryWorlds } from '../landing/components/story/story-worlds.js';
import { createCoreHeroDemo } from '../landing/content/core-hero-demo.js';
import type { HeroDemoSurface } from '../landing/content/landing-content.js';
import { getStoryCopy, type StoryText } from '../landing/content/story-copy.js';
import type { LandingLocale } from '../landing/i18n/locale.js';
import { INFORMATIONAL_CONTENT } from './informational-content.js';
import {
  PublicSiteLink,
  PublicSiteShell,
  usePublicDocumentMetadata,
} from './public-site-shell.js';
import { usePublicPageLocale } from './use-page-locale.js';

const StorefrontPage = lazy(() =>
  import('./storefront/public-storefront-page.js').then((module) => ({ default: module.PublicStorefrontPage })),
);

const DownloadPage = lazy(async () => {
  const module = await import('./release-pages.js');
  return { default: module.DownloadPage };
});
const CodeSigningPolicyPage = lazy(async () => {
  const module = await import('./release-pages.js');
  return { default: module.CodeSigningPolicyPage };
});

export type StaticPageKind = 'home' | 'apps' | 'download' | 'code-signing' | 'privacy' | 'terms';

type InformationalPageKind = Extract<StaticPageKind, 'home' | 'apps'>;

const LEGAL_DOCUMENTS = {
  privacy: {
    href: '/privacy.html',
    title: 'Privacy Policy',
  },
  terms: {
    href: '/terms.html',
    title: 'Terms of Service',
  },
} satisfies Record<Extract<StaticPageKind, 'privacy' | 'terms'>, { href: string; title: string }>;

function isLegalPage(kind: StaticPageKind): kind is keyof typeof LEGAL_DOCUMENTS {
  return kind === 'privacy' || kind === 'terms';
}

function LegalDocumentRedirect({ document }: { document: (typeof LEGAL_DOCUMENTS)[keyof typeof LEGAL_DOCUMENTS] }) {
  const location = useLocation();
  const next = document.href + location.search + location.hash;
  useEffect(() => {
    window.location.replace(next);
  }, [next]);

  return (
    <main className="web-static-page">
      <section>
        <h1>{document.title}</h1>
        <p>Opening the current Nimi {document.title}.</p>
        <a href={next}>Continue to {document.title}</a>
      </section>
    </main>
  );
}

const HOME_WORKSPACE_PILLS: Readonly<Record<LandingLocale, ReadonlyArray<{
  Icon: typeof Layers3;
  label: string;
}>>> = {
  zh: [
    { Icon: Cpu, label: 'AI 模型配一次，所有软件直接用' },
    { Icon: Layers3, label: '在 Home 与织羽之间无缝接着聊' },
    { Icon: ShieldCheck, label: '聊天与记忆默认留在你自己电脑上' },
  ],
  en: [
    { Icon: Cpu, label: 'Configure AI once across every app' },
    { Icon: Layers3, label: 'Pick up chats seamlessly across Home & Zhiyu' },
    { Icon: ShieldCheck, label: 'Chats and memory stay on your computer' },
  ],
};

function HomePageInner({
  locale,
  onLocaleChange,
}: {
  locale: LandingLocale;
  onLocaleChange: (locale: LandingLocale) => void;
}) {
  const copy = INFORMATIONAL_CONTENT[locale];
  const storyCopy = getStoryCopy(locale);
  const t: StoryText = (key) => storyCopy[key];
  const session = useHeroDemoSession();
  const [expandedHome, setExpandedHome] = useState(false);

  usePublicDocumentMetadata(`${copy.home.metaTitle} | Nimi`, copy.home.intro, '/home', locale);

  const openHomeSurface = (surface: HeroDemoSurface, target?: string) => {
    session.navigate(surface, target);
    setExpandedHome(true);
  };

  return (
    <PublicSiteShell locale={locale} onLocaleChange={onLocaleChange} activePath="/home">
      <section className="public-hero-section">
        <div className="story-container">
          <div className="public-hero-header">
            <span className="public-eyebrow">
              {locale === 'zh' ? '伙伴与世界 · 声音、记忆与海岛日常' : 'Companions & Worlds · Voice, Memory & Island Life'}
            </span>
            <h1>{copy.home.title}</h1>
            <p className="public-hero-lead">{copy.home.intro}</p>
            <div className="public-hero-actions">
              <PublicSiteLink to={withLocaleQuery('/download', locale)} className="story-button">
                <span>{copy.home.downloadCta}</span>
              </PublicSiteLink>
              <a href="#local-agent" className="story-button story-button-outline">
                <Sparkles size={16} aria-hidden="true" />
                <span>{locale === 'zh' ? '体验海岛日常与记忆开关' : 'Try Island Life & Memory'}</span>
              </a>
              <PublicSiteLink to={withLocaleQuery('/apps', locale)} className="story-link">
                <Blocks size={16} aria-hidden="true" />
                <span>{copy.home.appsCta}</span>
              </PublicSiteLink>
            </div>
          </div>

          <div className="public-home-stage">
            <StoryHome
              t={t}
              expanded={expandedHome}
              onExpanded={setExpandedHome}
              layout="hero"
            />
          </div>

          <div className="public-home-highlights-strip">
            {HOME_WORKSPACE_PILLS[locale].map(({ Icon, label }) => (
              <div key={label} className="public-home-highlight-pill">
                <Icon size={16} aria-hidden="true" />
                <span>{label}</span>
              </div>
            ))}
          </div>
        </div>
      </section>

      <StoryWorlds
        t={t}
        locale={locale}
        onOpenWorld={(worldId) => openHomeSurface('explore', `world:${worldId}`)}
      />

      <HomeCompanionBento locale={locale} />

      <section id="realm-origin" className="public-page-section public-section-tinted">
        <div className="story-container">
          <header className="story-heading public-section-heading-wide">
            <span className="story-eyebrow">{copy.home.worldsExampleTitle}</span>
            <h2>{copy.home.worldsTitle}</h2>
            <p>{copy.home.worldsBody}</p>
          </header>

          <ol className="public-visual-steps">
            <li className="public-info-card public-visual-step-card">
              <div className="public-visual-step-top">
                <span className="public-step-num">01</span>
                <div className="public-visual-step-avatars" aria-hidden="true">
                  <img src="/demo/explore/emberware-court-character-0.png" alt="" width={34} height={34} />
                  <img src="/demo/explore/meridian-archipelago-character-0.png" alt="" width={34} height={34} />
                  <img src="/demo/explore/d10-character-1.png" alt="" width={34} height={34} />
                </div>
              </div>
              <p>{copy.home.worldsExampleSteps[0]}</p>
            </li>
            <li className="public-info-card public-visual-step-card">
              <div className="public-visual-step-top">
                <span className="public-step-num">02</span>
                <span className="public-visual-step-chip" aria-hidden="true">
                  <FolderLock size={14} />
                  <span>{locale === 'zh' ? '落户本机文件夹' : 'Local Folder'}</span>
                </span>
              </div>
              <p>{copy.home.worldsExampleSteps[1]}</p>
            </li>
            <li className="public-info-card public-visual-step-card">
              <div className="public-visual-step-top">
                <span className="public-step-num">03</span>
                <span className="public-visual-step-chip" aria-hidden="true">
                  <Volume2 size={14} />
                  <span>{locale === 'zh' ? '私聊不外传' : 'Private Forever'}</span>
                </span>
              </div>
              <p>{copy.home.worldsExampleSteps[2]}</p>
            </li>
          </ol>

          <div className="public-info-card public-start-banner">
            <div className="public-start-banner-copy">
              <h3>{copy.home.startTitle}</h3>
              <p>{copy.home.startBody}</p>
            </div>
            <div className="public-hero-actions">
              <PublicSiteLink to={withLocaleQuery('/download', locale)} className="story-button">
                <span>{copy.home.downloadCta}</span>
                <ArrowRight size={16} aria-hidden="true" />
              </PublicSiteLink>
              <PublicSiteLink to={withLocaleQuery('/apps', locale)} className="story-button story-button-outline">
                <span>{copy.home.appsCta}</span>
              </PublicSiteLink>
            </div>
          </div>
        </div>
      </section>
    </PublicSiteShell>
  );
}

export const HOME_PAGE_INITIAL_DEMO: Readonly<{
  surface: HeroDemoSurface;
  target: string;
}> = {
  surface: 'explore',
  target: 'partners',
};

function HomePage() {
  const [locale, setLocale] = usePublicPageLocale();
  const demo = useMemo(() => createCoreHeroDemo(locale), [locale]);

  return (
    <HeroDemoSessionProvider
      key={locale}
      demo={demo}
      initialSurface={HOME_PAGE_INITIAL_DEMO.surface}
      initialTarget={HOME_PAGE_INITIAL_DEMO.target}
    >
      <HomePageInner locale={locale} onLocaleChange={setLocale} />
    </HeroDemoSessionProvider>
  );
}

function AppsPage({ slug }: { slug?: string }) {
  const [locale, setLocale] = usePublicPageLocale();
  const zh = locale === 'zh';
  const loading = (
    <PublicSiteShell
      activePath="/apps"
      locale={locale}
      onLocaleChange={setLocale}
      shellClassName="public-storefront-shell"
      mainClassName="public-storefront-page"
    >
      <div className="sf sf-status" role="status" aria-busy="true">
        <h1>{zh ? '探索应用' : 'Explore Apps'}</h1>
        <p>
          {slug
            ? zh
              ? '正在读取应用详情…'
              : 'Loading app details…'
            : zh
              ? '正在读取应用…'
              : 'Loading apps…'}
        </p>
      </div>
    </PublicSiteShell>
  );
  return (
    <Suspense fallback={loading}>
      <StorefrontPage
        slug={slug}
        locale={locale}
        onLocaleChange={setLocale}
      />
    </Suspense>
  );
}

// @nimi-authority: rule.nimi.platform.product-lifecycle.p-web-005a
// @nimi-authority: rule.nimi.platform.product-lifecycle.p-web-005e
export function StaticPage({ kind }: { kind: StaticPageKind }) {
  if (kind === 'download' || kind === 'code-signing') {
    const Page = kind === 'download' ? DownloadPage : CodeSigningPolicyPage;
    return (
      <Suspense fallback={<main className="web-static-page" aria-busy="true" aria-label="Loading Nimi release information" />}>
        <Page />
      </Suspense>
    );
  }
  if (isLegalPage(kind)) {
    return <LegalDocumentRedirect document={LEGAL_DOCUMENTS[kind]} />;
  }
  return <InformationalPage kind={kind} />;
}

function InformationalPage({ kind }: { kind: InformationalPageKind }) {
  const params = useParams<{ slug?: string }>();
  if (kind === 'home') {
    return <HomePage />;
  }
  return <AppsPage slug={params.slug} />;
}
