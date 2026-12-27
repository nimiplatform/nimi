# Nimi Home workspace

Use this private React 19 workspace package for changes shared by [Desktop Home](../../apps/desktop/README.md) and [Nimi Home Web](../../apps/web/README.md). If you are building a third-party App, start with [App Shell](../app-shell/README.md) and optional [Kit UI](../../kit/ui/README.md).

## One product, two carriers

Both clients render the same navigation body, stage, task overview and discovery views. A change to the order, layout, search scope or meaning of a common task belongs here or in the shared storefront package. Verify both production entry points with the same inputs. A different capability can remove or replace the affected action, while a narrow viewport can reflow it.

| Shared owner | Input supplied by each carrier |
| --- | --- |
| Home shell | Current destination, logo, admitted links and utility controls. Desktop retains its window chrome and navigation controller. Web retains URLs, history, focused confirmations and browser authentication. |
| Overview | Date, greeting, shared composer, personal work, messages, quick jump, application dock and device facts. Each host supplies its connection and navigation. Desktop also supplies native workspace and receiver controls. |
| Explore | Authorized worlds, characters, common ordering and detail content. The client performs Realm reads, owns position and binds allowed actions. |
| Settings | Account menu destinations, settings search, detail headings, profile fields and preview, privacy choices, friend requests and login sessions. Each client supplies account values, save operations and its own navigation. |
| Connections | Device facts, availability, access filters and source rows. Desktop owns approval. A browser presents controls only when its verified session admits them. |
| `@nimiplatform/storefront-ui` | Public discovery and detail presentation. Each host binds its directory, current availability and explicit actions. Private PC inventory stays on the PC. |

Cache reading positions and permitted display data separately from dynamic launch and access decisions. Never restore an approval, execution or authenticated state from a card. React components in this package accept presentation values and events only. Keep imports from Desktop, Web, Electron, Runtime and Realm out of this package.

## Compose a page

1. Load `@nimiplatform/home-shell-ui/styles.css` in the host's styles.
2. Import `HomeShellFrame` from `@nimiplatform/home-shell-ui`. Supply navigation through `HomeShellFrameProps` and `HomeShellNavItem`.
3. Lay out the active page with `HomeStageLayout` and `HomeStageContent`. Group related controls in `HomeStageCard` or `HomeRecessedWell`. Use `HOME_STAGE_CONTENT_COLUMN_CLASS` or `resolveHomeStageContentColumnClass` for column width.
4. Load the catalog and details through `@nimiplatform/home-shell-ui/explore` and the reading view through `@nimiplatform/home-shell-ui/world-reader`. The overview can render `ExploreCatalogSkeleton` while the catalog loads. Both clients resolve the same bundled Source Han typefaces in the exploration stylesheet.
5. Use `HomeSettingsWorkspace` for the searchable sidebar and narrow-screen back navigation. Supply link destinations in the browser and controller actions in Desktop. Use `HomeTaskPanel` for the main task input, which owns its single focus treatment.

Keep navigation state, data loading and actions in the consuming App. Desktop can supply Electron behavior while Web supplies browser behavior. Shared layout code stays independent of Electron IPC, Realm and Runtime logic.

## Peer Dependencies

- `@nimiplatform/kit` (`workspace:*`)
- `react` (`^19.0.0`)
- `react-dom` (`^19.0.0`)

## Verification

Review the layout in both hosts. At the repository root, run the package checks.

```bash
pnpm --filter @nimiplatform/home-shell-ui typecheck
pnpm --filter @nimiplatform/home-shell-ui test
pnpm --filter @nimiplatform/home-shell-ui lint
pnpm --filter @nimiplatform/home-shell-ui build
```
