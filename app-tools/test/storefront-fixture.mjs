import { PNG } from 'pngjs';

export function artwork(w, h, color) {
  const png = new PNG({ width: w, height: h });
  for (let i = 0; i < png.data.length; i += 4) png.data.set(color, i);
  return PNG.sync.write(png);
}

export function sample() {
  const alt = { zh: '花园', en: 'Garden' };
  const storefrontLocale = (name) => ({
    tagline: name,
    highlights: [{ id: 'visit', title: name, description: name, showcase_id: 'day' }],
  });
  const poster = (id, file) => ({
    id,
    kind: 'poster',
    target_carrier: 'hosted-web',
    is_fictional_sample: true,
    title: alt,
    caption: alt,
    alt,
    default: file,
  });
  return {
    schema_version: 2,
    app_id: 'studio.garden',
    profile: 'standalone',
    manifest_role: 'submitted-input',
    carriers: ['web'],
    locales: {
      en: { display_name: 'Garden', summary: 'Garden' },
      zh: { display_name: '花园', summary: '花园' },
    },
    surface_tone: 'auto',
    app_access: ['runtime.consume'],
    storage_policy: { kind: 'nimi-mediated-default' },
    metadata: {
      icon: 'icon.png',
      storefront: {
        schema_version: 2,
        default_locale: 'en',
        primary_genre: 'lifestyle',
        secondary_genres: [],
        tag_ids: ['garden'],
        brand: { accent_color: '#304830', surface_tone: 'light' },
        locales: { zh: storefrontLocale('花园'), en: storefrontLocale('Garden') },
        media: {
          capsule_wide: { alt, default: 'wide.png' },
          hero_banner: { alt, default: 'hero.png', focal_point: { x: 0.7, y: 0.5 } },
          showcase: [poster('day', 'wide.png'), poster('night', 'night.png')],
        },
      },
    },
  };
}
