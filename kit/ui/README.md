# Kit UI

Compose a React screen from shared controls, themes and motion. The App supplies the content, data and callbacks. Desktop Home and Web use these same primitives.

## Set up a screen

1. Import Tailwind v4, `@nimiplatform/kit/ui/styles.css` and the selected theme in a single CSS entry. See [the setup example](../README.md#2-theming--styling-setup). Choose `@nimiplatform/kit/ui/themes/light.css` or `@nimiplatform/kit/ui/themes/dark.css`. Add `@nimiplatform/kit/ui/themes/nimi-density-compact.css` for compact spacing.
2. Import components such as `Surface`, `Button` and `NimiThemeProvider` from `@nimiplatform/kit/ui`. Use the shared tokens and supported materials for consistent behavior across themes.
3. Add focus treatment from `@nimiplatform/kit/ui/a11y` and motion preferences from `@nimiplatform/kit/ui/motion`. Use `@nimiplatform/kit/ui/icon-frame` to frame App artwork.

## AI capability icons

`capabilityIcon(contract)` from `@nimiplatform/kit/ui` returns the default Lucide icon for a capability such as `image.upscale`. Use it when a row represents the capability itself. A workflow that uses the same capability can keep its own action icon, as Lab does for chat streaming and tool calls. Keep an accessible label on the control and mark its decorative icon `aria-hidden`.

## Standard App chrome

`@nimiplatform/kit/ui/app-chrome` exports `NimiAppChrome`, `NimiNavigationProvider`, navigation hooks, and `NimiNavigationLink`.

1. Create a single controller with [Core navigation](../core/README.md), your destination validator and a leave policy. Render from snapshots and pass each navigation action through the controller.
2. Supply App metadata, `locale` and an optional `sidebar`. Omitting the sidebar hides its toggle, menu item and shortcut help. Use `scopeKey` only to invalidate local UI state.
3. While sign-in or business controls block navigation, keep help and window management available. Chrome restores the original selection before executing an edit command.
4. Store references in navigation history. Keep drafts, business data and one-time actions inside the App.

## Verification

- `pnpm --filter @nimiplatform/kit build`
- `pnpm --filter @nimiplatform/kit test`
- `pnpm check:nimi-kit` (includes `pnpm check:nimi-design-artifacts`)
