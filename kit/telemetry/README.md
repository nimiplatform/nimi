# Kit Telemetry

Use these helpers to follow a renderer action through logs or to show a recovery message after a React component throws. Desktop, Lab and Web can share the same helpers without importing Node or Electron in the renderer.

## Trace an action

Import `createRendererFlowId` and `logRendererEvent` from `@nimiplatform/kit/telemetry`. Reuse the flow ID across related events. Use `resolveRendererSessionTraceId` for session correlation. The host supplies its event schema and transport. For Runtime messages, register a logger with `setRuntimeLogger` and emit with `emitRuntimeLog`.

## Contain a render failure

Wrap the affected React subtree with `ShellErrorBoundary` from `@nimiplatform/kit/telemetry/error-boundary`. Supply `appName`, localized `fallbackTitle` and `fallbackHint`, and an optional `onError` handler. Keep sensitive data out of error messages. The boundary logs a shortened message and component stack.

## Verification

- `pnpm --filter @nimiplatform/kit build`
- `pnpm check:nimi-kit`
