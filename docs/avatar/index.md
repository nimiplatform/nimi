<!-- nimi-docs: {"authority":["rule.nimi.platform.product-lifecycle.p-pkgrel-009","rule.nimi.runtime.agent-participation.r195","rule.nimi.runtime.agent-participation.r196"],"sources":["app-tools/lib/app-manifest-v2.mjs","sdks/typescript/core/app/local-app-runtime-platform-embodiment.ts"]} -->

# Display a partner on the desktop

Home and Zhiyu can continue a conversation without a floating character. To build a desktop display app, use a Home, Runtime and SDK from the same development source. The public 0.3.0 installers contain an earlier bundled Avatar and do not provide this independent receiver contract.

## Choose a receiver

A default app applies to future requests. A partner-specific choice overrides the default. Choosing an app just for this request leaves both preferences intact. Check the receiver and its source before sharing a model. Stopping the display prevents further reads but cannot retrieve files already delivered.

A receiver can draw its own character or support a specific type of work. See [VRM with a listening animation](/avatar/vrm-motion-authoring) and [Live2D dependencies](/avatar/live2d-integration).

## Integrate a display-only app

Declare your actual supported formats in `nimi.app.yaml`. For an app that reads a VRM body and its associated animation, include these fields.

```yaml
app_access:
  - agent.embodiment
embodiment_formats: [vrm, vrma]
```

Use the current protected desktop session’s `client.embodiment.receive` method. Treat the display ID as specific to this assignment.

1. Poll for a request. During preparation, read only the assigned materials, check dependencies and prepare the renderer silently. Reject unsupported work.
2. Request activation. Runtime checks the receiver, session, assignment and work again. A process launch or decoded file alone cannot establish an active display.
3. Acknowledge visibility after the requested partner appears. Honor the returned playback eligibility. Keep the display silent if the previous receiver has not confirmed release.
4. Report a hidden or muted instance, stop affected media immediately and release the assignment on exit. Discard old session handles on revocation.

The display permission does not authorize sending messages, listing unrelated companions or changing settings. Request additional permissions only for features the app provides.

## Keep playback predictable

Quiet follows the selected partner on this account and computer. Hiding a window, muting it or pausing a device affects that instance. A configured voice alone does not request synthesis. Automatic speech belongs to the eligible receiver when the reply commits. Discard late audio after a switch. Manual read-aloud stays with the initiating view, and live audio belongs to the active call.

## Source Basis

- [`.nimi/spec/runtime/agent-participation.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/agent-participation.authority.yaml)
- [`.nimi/spec/platform/product-lifecycle.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/product-lifecycle.authority.yaml)
- [`app-tools/lib/app-manifest-v2.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/app-manifest-v2.mjs)
- [`sdks/typescript/core/app/local-app-runtime-platform-embodiment.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/app/local-app-runtime-platform-embodiment.ts)
