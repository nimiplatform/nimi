# Connect window controls to a host

Use `@nimiplatform/kit/shell/capabilities` for shared operation IDs, command names and error types. The [renderer bridge](../renderer/README.md) sends requests to the host. [Electron main](../electron/README.md) handles native operations. The command catalog comes from [platform-standard-shell-capabilities.yaml](https://github.com/nimiplatform/nimi/blob/main/config/platform-standard-shell-capabilities.yaml).

## Bind a window

1. Bind through the standard bridge with `NimiChromeBindRequest`. If the host cannot bind, report the typed unavailable state.
2. Read `NimiChromeState`. Check menu placement, window dragging, caption geometry, native commands and shortcut handling independently. These values describe behaviors and cannot identify the OS.
3. Update through `NimiChromeStateSetRequest` and send commands with `NimiChromeCommandRequest`. Every operation after bind, including command and state events, uses the generation issued by the host. State updates carry only registered command IDs and booleans. Locale selects an English or Chinese command catalog.
4. Release the binding with `NimiChromeUnbindRequest` when the view closes.

Electron main selects the native platform and window. Renderer code cannot inject a role, label, URL or script, select a different window, or receive native handles or clipboard text.
