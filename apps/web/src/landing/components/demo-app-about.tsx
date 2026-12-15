import about from '../generated/preview-about.json' with { type: 'json' };
import type { HeroDemoAppItem } from '../content/landing-content.js';
import type { LandingLocale } from '../i18n/locale.js';

const descriptions: Partial<Record<HeroDemoAppItem['id'], (typeof about)[keyof typeof about]>> = about;

export default function AppAbout({ app, locale }: { app: HeroDemoAppItem; locale: LandingLocale }) {
  const entry = descriptions[app.id]?.[locale];
  if (!entry) {
    return <p>{locale === 'zh'
      ? '此预览使用示例数据。可以在这里试用界面，不会修改本机的应用或文件。'
      : 'Try this interface with sample data. The preview leaves apps and files on your device unchanged.'}</p>;
  }
  return (
    <>
      <p>{entry.tagline}</p>
      {entry.highlights.map(({ title, description }) => (
        <section key={title} className="mt-3">
          <h4 className="font-semibold">{title}</h4>
          <p>{description}</p>
        </section>
      ))}
    </>
  );
}
