# Publish an App storefront

The storefront introduces the experience people can try. Keep the default App introduction in root `NIMI_APP.md`. In `nimi.app.yaml`, select `metadata.storefront.schema_version: 2`, a `default_locale`, one `primary_genre`, up to two distinct `secondary_genres`, one to six `tag_ids`, and `brand.accent_color` and `brand.surface_tone`. The Registry reviews genre and tag membership against its catalog taxonomy.

For each public locale, supply `display_name`, `tagline`, `summary`, and one to four `highlights` with `id`, `title` and `description`. The English and Chinese entries are required for public listing. A highlight can reference a poster through `showcase_id`. A localized introduction can name a repository-relative `introduction_file`. The default always uses `NIMI_APP.md`. Other languages use their declared file, `NIMI_APP.<locale>.md` when present, or the default introduction.

## Prepare artwork

Use a square 512px icon from `metadata.icon`, a 16:9 `capsule_wide`, a 21:9 or 16:9 `hero_banner`, and two to six 16:9 `showcase` posters. Use a 3:4 `capsule_portrait` for a separate portrait composition. A curated spotlight also uses a transparent `logo_mark`. Supply static PNG or WebP images. Native icons use PNG. Each ordinary image may be up to 2 MiB, the icon 512 KiB, the wordmark 1 MiB, and all images together must fit a 32 MiB stored ZIP.

Each image slot declares a repository-relative `default` path, localized `alt`, and optional alternate paths in `locales`. A hero can identify its subject with `focal_point.x` and `.y` in the range 0 to 1. An icon without a separate slot uses the App names as its accessible labels. Each poster carries a unique `id`, `kind: poster`, localized `title`, `caption` and `alt`, a `target_carrier` of `desktop`, `hosted-web`, `bundled` or `all`, and a boolean `is_fictional_sample`.

Use a branded composition for the capsule and hero. Arrange the posters as a short sequence of experiences. At least one shows a real scene, interaction or result available on the indicated carrier. Confirm that the subject is recognizable at card size and remains visible on a narrow screen. Use clearly identified fictional material when illustrating personal or family records. Automated light-edge and low-variance warnings are editorial prompts.

## Check and release

```sh
pnpm exec nimi-app check --storefront --json
pnpm exec nimi-app pack --storefront --rev 1 --json
```

The pack result gives the exact manifest and ZIP paths, sizes and SHA-256 digests. Repeating a pack with the same source yields the same bytes. The local preview, check and pack read the same declared artwork. Images select the exact locale, language base or default asset. Switching languages can require fetching another image.

Run `nimi-app sync` in an independent publishing repository to install `.github/workflows/nimi-storefront-release.yml`. A protected `storefront-v<revision>` tag builds and attests both release assets. The Nimi monorepo maps `storefront-zhiyu-v<revision>` directly to `apps/zhiyu`. Each public revision requires its own reviewed Registry record. The publishing tag does not activate it.

For offline and private packages, localized names, summaries and introductions live in the version-bound `app-info.json` `localization` block. Those packages can supply translations without a public storefront or artwork release.
