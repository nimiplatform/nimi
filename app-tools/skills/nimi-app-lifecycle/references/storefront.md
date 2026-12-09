# Publish an App storefront

The storefront introduces the experience people can try. Root `NIMI_APP.md` is ALWAYS the canonical English (`en`) introduction; non-`en` peer translations use `NIMI_APP.<lang>.md` (`NIMI_APP.en.md` is strictly forbidden).

In `nimi.app.yaml` (`schema_version: 2`):
- Declare top-level `locales.<lang>.{display_name, summary}` (including required `locales.en`). This top-level `locales` map is the single source projected to both `app-info.json` and Storefront v2 — do NOT duplicate `display_name` or `summary` inside `metadata.storefront.locales.<lang>`.
- Under `metadata.storefront`, set `schema_version: 2`, `default_locale: en`, one `primary_genre`, optional up to two distinct `secondary_genres`, optional up to six `tag_ids`, and `brand.accent_color` + `brand.surface_tone` (`light | dark | vivid`, distinct from top-level shell `surface_tone: light | dark | auto`).
- For each public locale in `metadata.storefront.locales.<lang>`, supply `tagline` and optional up to four `highlights` (`id`, `title`, `description`, optional `showcase_id`). Both English (`en`) and Chinese (`zh`) entries — including `NIMI_APP.md` (en) and `NIMI_APP.zh.md` (zh) or an explicit non-`en` `introduction_file` — are required for public listing. `en` always uses root `NIMI_APP.md` (cannot specify `introduction_file` or `NIMI_APP.en.md`). In offline `app-info.json` (`localization`), missing non-`en` introductions are omitted rather than copied from `NIMI_APP.md` so Home falls back cleanly; public `check/pack --storefront` requires an introduction for every declared public locale.

## Prepare artwork

Use a square 512px icon from `metadata.icon`, a 16:9 `capsule_wide` (also used as the fallback hero when `hero_banner` is omitted), an optional 21:9 or 16:9 `hero_banner`, and one to six 16:9 `showcase` posters. Use a 3:4 `capsule_portrait` for a separate portrait composition. A curated spotlight also uses a transparent `logo_mark`. Supply static PNG or WebP images. Native icons use PNG. Each ordinary image may be up to 2 MiB, the icon 512 KiB, the wordmark 1 MiB, and all images together must fit a 32 MiB stored ZIP.

Each image slot declares a repository-relative `default` path, localized `alt`, and optional alternate paths in `locales`. A hero can identify its subject with `focal_point.x` and `.y` in the range 0 to 1. An icon without a separate slot uses the App names as its accessible labels. Each poster carries a unique `id`, `kind: poster`, localized `title`, `caption` and `alt`, a `target_carrier` of `desktop`, `hosted-web`, `bundled` or `all`, and a boolean `is_fictional_sample`.

Use a branded composition for the capsule and optional hero. Arrange the posters as a short sequence of experiences. At least one shows a real scene, interaction or result available on the indicated carrier. Automated checks validate format, dimensions, aspect ratio, static decodability, visible artwork and bounded size without heuristic pixel-aesthetic warnings.

## Check and release

```sh
pnpm exec nimi-app check --storefront --json
pnpm exec nimi-app pack --storefront --rev 1 --json
```

Pass `--production` in release preflight (`check --storefront --production` / `pack --storefront --rev <int> --production`) to reject any local `.tgz` Nimi overrides or local lockfile resolutions while producing the deterministic manifest and Store-0 ZIP.

Run `nimi-app sync` in an independent publishing repository to install `.github/workflows/nimi-storefront-release.yml`, where a protected `storefront-v<revision>` tag builds and attests both release assets. Storefront v1 (`*-storefront-media.zip` inside native `pack --aggregate`) is retired; storefront publication uses only `nimi-app pack --storefront --rev <int>` and `nimi-storefront-release.yml`.

For offline and private packages, localized names, summaries and optional non-`en` introductions live in the version-bound `app-info.json` `localization` block.
