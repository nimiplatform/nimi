# App discovery in Home and on the Web

This private React 19 package renders catalog and App detail views for [Desktop Home](../../apps/desktop/README.md) and [Nimi Home Web](../../apps/web/README.md). App authors prepare their own listing with the [Storefront publishing guide](https://docs.nimi.ai/ship/).

## Trace a listing

1. Validate directory data with `@nimiplatform/storefront-ui/core`. Use `storefrontHomeSchema`, `storefrontPageSchema`, `storefrontCardSchema`, `storefrontDetailSchema`, `storefrontFiltersSchema` or `storefrontWebEntrySchema` for the corresponding response or input.
2. Select copy and media with `storefrontLanguage`, `storefrontText` and `storefrontImage`. The same entry exports `appendRetryParam` and `isAiRuntimeAccessDomain`.
3. Load `@nimiplatform/storefront-ui/styles.css`. Provide the host's directory reader and navigation to the React components from `@nimiplatform/storefront-ui`.

| View | Exports |
| --- | --- |
| Browse, search and filter | `AppDiscovery`, `AppDiscoveryFilters`, `useDiscoveryView`, `useStorefrontDiscovery` |
| Read and page through a directory | `StorefrontDirectory`, `continueStorefront` |
| Revisit an App | `RecentApps`, `RecentAppShortcut` |
| Inspect an App | `StorefrontDetailPage`, `StorefrontDetailView`, `ExperienceGallery` |
| Explain requirements and safety | `StorefrontSafety`, `formatAccessLabel`, `formatCapabilityLabel`, `deriveCarrierBadges` |
| Artwork and local previews | `AppIcon`, `CapsulePreview`, `OriginLabel`, `StoreImage` |

## Integrate discovery

[Desktop](../../apps/desktop/src/shell/renderer/features/apps/store/apps-store-view.tsx) and [Web](../../apps/web/src/auth/account-apps.tsx) read the public directory through their own adapters. Apply `isDiscoverableProduct` and `matchesDiscoveryProduct` to the public results. Use `useStorefrontDiscovery` to project them into `AppDiscovery`. This preserves directory order, localized copy, cover art and shared on-demand previews across cards, shelves and features.

Use `AppDiscoveryFilters` with the directory taxonomy. The host owns the active filters, pagination requests and vertical scroll position. Preserve `useDiscoveryView()` across detail navigation to restore the selected feature, shelf and layout. Keep local registrations and private imports in the Desktop inventory.

Each card's `onOpen` leads to details. Provide `detailHref` to support native link gestures and `quickOpen` for a separate, currently authorized Web launch. Retain a descriptive status when a launch needs verification. The host controls eligibility and handles the click. A cached listing can remain readable after its launch link expires.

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
