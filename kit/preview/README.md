# Preview Nimi Kit components

Compare colors, spacing and overlays while editing `kit/ui/src`. The preview reads the source directly, so you can inspect a change before building Kit.

## Run

From the Nimi repository root, start the preview and open the address printed by Vite.

```bash
pnpm kit:preview          # dev server on :1470 (source-linked to kit/ui/src)
```

## Reproduce a view

Add `?scheme=dark&density=compact&section=overlays&overlay=dialog` to the preview URL to inspect a compact dialog in dark mode. Remove individual parameters to return to the defaults.

| Parameter | Values |
| --- | --- |
| `scheme` | `light` (default), `dark` |
| `density` | `regular` (default), `compact`, `expressive` |
| `section` | `foundations`, `typography`, `actions`, `inputs`, `overlays`, `feedback` |
| `overlay` | `dialog`, `drawer`, `popover` |

After checking the isolated control, verify layout, keyboard access and focus in the App that uses it.
