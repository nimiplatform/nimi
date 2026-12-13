# Display Realm media

Use the delivery descriptor returned by Realm for images, portraits and video. The descriptor carries the available URLs and permissions. Keep local Blob previews and exact-byte assets such as VRM models, Live2D textures, packages and inference inputs on their own loading paths.

## Choose a component

Import `MediaImage`, `MediaAvatar` or `MediaVideo` from `@nimiplatform/kit/features/media`. Use `@nimiplatform/kit/features/media/headless` for descriptor validation and image candidate selection without React.

### Images and avatars

Pass `delivery`, a declared `purpose` and layout-specific `sizes`. With a complete candidate family, `sizes="auto, 320px"` uses native lazy sizing. Eager auto-sized images and `boundedFamily` sets first measure the available space. Cards default to a 640 px cap.

On a transport failure, Kit can retry the original URL or use a renewed grant once. A successful load resets the retry budget. When access is denied, show the unavailable state. Never construct another delivery URL, append cache-busting parameters or substitute an external URL. Only download `originalUrl` on an explicit user action. Use `previewUrl` for audio.

### Video

Install the optional `hls.js` peer for HLS playback in browsers without native support. `MediaVideo` loads segments on play and bounds the buffer. Supply `refresh` from the business read that produced the descriptor and localized `onUnavailable` UI. One failed-load refresh preserves playback position. Revoked content stays unavailable without fetching the original or using an owner-only endpoint.

## Verification

```bash
pnpm --filter @nimiplatform/kit build
pnpm --filter @nimiplatform/kit test
pnpm check:nimi-kit
```
