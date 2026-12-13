# App discovery in Home and on the Web

This private React 19 package renders catalog and App detail views for [Desktop Home](../../apps/desktop/README.md) and [Nimi Web](../../apps/web/README.md). App authors prepare their own listing with the [Storefront publishing guide](../../docs/ship/index.md).

## Trace a listing

1. Validate directory data with `@nimiplatform/storefront-ui/core`. Use `storefrontHomeSchema`, `storefrontPageSchema`, `storefrontCardSchema`, `storefrontDetailSchema`, `storefrontFiltersSchema` or `storefrontWebEntrySchema` for the corresponding response or input.
2. Select copy and media with `storefrontLanguage`, `storefrontText` and `storefrontImage`. The same entry exports `appendRetryParam` and `isAiRuntimeAccessDomain`.
3. Load `@nimiplatform/storefront-ui/styles.css`. Provide the host's directory reader and navigation to the React components from `@nimiplatform/storefront-ui`.

| View | Exports |
| --- | --- |
| Browse and spotlight | `StorefrontCatalog`, `StorefrontSpotlight`, `StorefrontDirectory` |
| Inspect an App | `StorefrontDetailPage`, `StorefrontDetailView`, `ExperienceGallery` |
| Explain requirements and safety | `StorefrontSafety`, `formatAccessLabel`, `formatCapabilityLabel`, `deriveCarrierBadges` |
| Cards, images and navigation | `AppIcon`, `CapsuleCard`, `CapsulePreview`, `OriginLabel`, `ProductLink`, `StoreImage` |

## Peer Dependencies

- `@nimiplatform/kit` (`workspace:*`)
- `lucide-react`
- `react` (`^19.0.0`)
- `react-dom` (`^19.0.0`)

## Verification

Run these checks from the repository root. For presentation changes, also inspect both hosts with translated text and a product that has only one available launch target.

```bash
pnpm --filter @nimiplatform/storefront-ui typecheck
pnpm --filter @nimiplatform/storefront-ui lint
pnpm --filter @nimiplatform/storefront-ui build
pnpm --filter @nimiplatform/storefront-ui test
```
