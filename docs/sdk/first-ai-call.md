# Making Your First AI Call

Welcome to building your first AI-native Nimi App! In this walkthrough, you will make a live text generation request in just a few lines of code.

Along the way, you will see Nimi's core design philosophy in action: **your application code never touches API keys, internal gRPC endpoints, or vendor-specific routing logic—it simply declares what it wants to achieve.**

---

## 1. Prepare the App

Start the App with its scaffolded `pnpm dev` entry. Use the App Shell status control to sign in and connect to your Runtime. Select a model for the declared `main` slot before sending a prompt.

## 2. Stream a Text Reply

The starter's `src/main.ts` already contains a prompt form and the code to send a request. Its submit handler reads the current App Shell scope. Here is the same call as a function that appends each text delta through a callback.

```ts
import { waitForNimiShell } from '@nimiplatform/app-shell';

export async function streamReply(prompt: string, append: (text: string) => void) {
  const shell = await waitForNimiShell();
  const scope = shell.scope;
  if (!scope) throw new Error('Sign in and connect to your Nimi Runtime.');

  const stream = await scope.client.ai.text.streamTurn({
    messages: [{ role: 'user', text: prompt }],
  });
  for await (const event of stream) {
    if (scope.signal.aborted) return;
    if (event.type === 'delta') append(event.text);
    if (event.type === 'failed') throw new Error(event.actionHint || event.reasonCode);
  }
}
```

---

## 3. Quick Diagnostics

When troubleshooting, distinguish between a request that is still in flight and one that has failed, and preserve the full error details for inspection. Note that `principal-unauthorized` and `runtime-unavailable` below are Lab presentation categories rather than universal raw SDK error codes:

| Issue | Root Cause | Resolution |
| :--- | :--- | :--- |
| `AI_CONFIG_NOT_FOUND` | No model is configured for this capability | Open the model control for the `main` slot and choose an available route. |
| `principal-unauthorized` | The current session or caller is not authorized for this operation. | Check sign-in and this app’s Nimi Access status in Nimi Home, then verify the required access declarations in `nimi.app.yaml`; AI calls require `runtime.consume`. |
| `runtime-unavailable` | Local Runtime service is not running | Open or restart Nimi Home and confirm Runtime is running (monorepo source contributors can also check `pnpm dev:runtime`). |
| Timeout / Unresponsive | Insufficient local VRAM or remote network latency | Check Runtime terminal output, switch to a smaller model, or verify internet connectivity. |

---

## Next Steps

- [Explore SDK Capabilities](/sdk/) — Discover streaming, Agent orchestration, and Realm resources
- [AI Capability Intent Architecture](/sdk/ai-config-surface) — Deep dive into multi-model dispatch and user sovereignty
- [Build Rich UI with Nimi Kit](/platform/kit/use-kit-in-app) — Integrate ready-to-use cross-platform components

## Source Basis

- [`app-tools/templates/default-starter/src/main.ts`](https://github.com/nimiplatform/nimi/blob/main/app-tools/templates/default-starter/src/main.ts)
- [`sdks/typescript/core/app/local-app-runtime-platform-ai-config.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/app/local-app-runtime-platform-ai-config.ts)
- [`.nimi/spec/sdks/feature-clients.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/sdks/feature-clients.authority.yaml)
