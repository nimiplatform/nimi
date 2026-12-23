# Nimi examples

**[Run Hello Nimi Notes](apps/hello-nimi-app/README.md)** to see how a small App uses a model someone has already set up in Nimi. Paste a note, watch the summary appear, and save it. Reopen the App to read the original and summary together. The App never asks for a provider key.

Prepare a [compatible development environment](https://docs.nimi.ai/start/install) first. Desktop development with these v2 projects needs Nimi Home 0.3.0-rc.1 or later, a signed-in account and Developer Mode. Prepare a text model to run Notes. Use the package versions declared in each example. For a release candidate, check the example’s setup notes before installing.

| Where are you starting? | Next step |
| --- | --- |
| I want a blank project and a first model reply | [Create a new App](https://docs.nimi.ai/start/create-an-app). Use `pnpm run init` on the untouched starter. |
| I copied a complete example | Follow its README in a standalone directory. Use `pnpm exec nimi-app init --adopt` to keep its customized files. |
| I already have an App | [Connect an existing project](https://docs.nimi.ai/build/#adopt). Keep your UI, account system and business logic. |
| I use Vercel AI SDK 7 | [Adapt the model](sdk/04-vercel-ai-sdk.ts) for `generateText`, `streamText` or a tool loop you control. |

## Call a model from an App

The TypeScript files under [sdk/](sdk/) export functions you can use in an App. For example, in a project with a mounted `<nimi-shell>`, `runtime.consume` access and a configured text slot named `main`, copy [01-first-call.ts](sdk/01-first-call.ts) next to your calling module. The module below sends one request when loaded. Sign in and choose a model first.

```ts
import { waitForNimiShell } from '@nimiplatform/app-shell';
import { answer } from './01-first-call';

const shell = await waitForNimiShell();
const scope = shell.scope;
if (!scope) throw new Error('Sign in and connect to Nimi first.');
const reply = await answer(scope.client, 'Suggest a title for a field guide to clouds.', {
  slotId: 'main',
  signal: scope.signal,
});
console.log(reply);
```

The prompt goes to the model selected for `main`. A cloud provider may charge for the request. For a working model picker, cancellation and handling account changes, see [the Notes UI](apps/hello-nimi-app/src/main.ts).

## Pick a recipe

`07-voice-create.ts` and `09-media-jobs.ts` import `waitWithAbort` from `05-scenario-job.ts`; keep that helper if copying either recipe standalone.

| Recipe | Task |
| --- | --- |
| [`01-first-call.ts`](sdk/01-first-call.ts) | Send one text prompt and read response metadata |
| [`02-streaming.ts`](sdk/02-streaming.ts) | Stream text and stop generation |
| [`03-ai-config.ts`](sdk/03-ai-config.ts) | Open the model picker and use account defaults |
| [`04-vercel-ai-sdk.ts`](sdk/04-vercel-ai-sdk.ts) | Adapt the Nimi model for Vercel AI SDK 7 |
| [`05-scenario-job.ts`](sdk/05-scenario-job.ts) | Submit, observe, cancel, and recover jobs by submission ID |
| [`06-errors.ts`](sdk/06-errors.ts) | Inspect error codes, trace IDs, and recovery options |
| [`07-voice-create.ts`](sdk/07-voice-create.ts) | Request a voice from a description and manage voice assets |
| [`08-remote-runtime.ts`](sdk/08-remote-runtime.ts) | Sign in and generate through a remote primary PC |
| [`09-media-jobs.ts`](sdk/09-media-jobs.ts) | Generate images, transcribe speech, or upscale media |
| [`10-tools-and-structured.ts`](sdk/10-tools-and-structured.ts) | Request structured output or run a tool loop |
| [`11-embeddings-rerank-decide.ts`](sdk/11-embeddings-rerank-decide.ts) | Search and rank text or choose among options |
| [`12-storage-and-agents.ts`](sdk/12-storage-and-agents.ts) | Store private data or work with a companion and realtime sessions |
| [`13-testing-with-sdk.ts`](sdk/13-testing-with-sdk.ts) | Test a stream without a live model |
| [`advanced/app-access.ts`](sdk/advanced/app-access.ts) | Handle a revoked session or inspect native access |
| [`advanced/raw-stream-turn.ts`](sdk/advanced/raw-stream-turn.ts) | Manage a low-level stream's lifetime |

## Connect a website, device or service

- **Own website with existing accounts** — [Remote Writing Desk](remote-runtime-web/README.md) links website accounts to Nimi and sends AI requests directly between the browser and the user's PC. [Remote session code](sdk/08-remote-runtime.ts) shows login and connection state.
- **PC backend** — [Tunnel Notes Reference](apps/pc-app-tunnel/README.md) uses relative `fetch('/api/notes')` calls. Test the local proxy separately from the authorized cross-device tunnel.
- **Android** — [Connect an Android App](https://docs.nimi.ai/start/connect-android-app) covers Capacitor. The [React Native adapter](remote-runtime-mobile/README.md) is an optional transport component.
- **Node or backend** — [Standalone Runtime and Realm clients](integrations/standalone-runtime-realm.ts) show which operations require a protected Desktop session.
- **App-to-App calls** — [Use or provide an integration](https://docs.nimi.ai/runtime/integrations) explains how to discover operations, obtain permission and track a result.

## Check this repository

From the Nimi repository root, run the example tests or check TypeScript against already-built dependencies.

```bash
pnpm --filter @nimiplatform/examples test
pnpm --filter @nimiplatform/examples run check:types
```

The tests exercise example logic with test clients and models. To verify a model route, run Notes and observe a reply. The Web and mobile references have their own checks.

With the standalone `nimi` binary on your path, [the CLI check](runtime/cli-quickstart.sh) reports its version, validates a non-production configuration only when `NIMI_RUNTIME_CONFIG_PATH` is set, and checks the installed service on Windows.

```bash
bash -n examples/runtime/cli-quickstart.sh
bash examples/runtime/cli-quickstart.sh
```
