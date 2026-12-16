<!-- nimi-docs: {"authority":["rule.nimi.platform.app-ecosystem.p-napp-035a","rule.nimi.platform.app-ecosystem.p-scaf-001a"],"sources":["app-tools/package.json","examples/apps/hello-nimi-app/nimi.app.yaml","examples/apps/hello-nimi-app/index.html","examples/apps/hello-nimi-app/src/notes-store.ts","examples/apps/hello-nimi-app/src/main.ts","sdks/typescript/core/ai/config-selection.ts","examples/apps/hello-nimi-app/package.json"]} -->

# Hello Nimi Notes: summarize and save

Try a complete feature in a small app. The user chooses a model, watches a summary arrive and decides whether to keep it. The app owns the save decision and the saved notes.

## Run the example

Use the [same setup as the starter](/start/install). Fetch [`examples/apps/hello-nimi-app/`](https://github.com/nimiplatform/nimi/tree/main/examples/apps/hello-nimi-app) into a standalone folder outside the Nimi workspace (for example, download the folder or copy it from a shallow clone), then open a terminal there. Because this is an existing project, use `init --adopt` to keep its customized files.

```bash
pnpm install
pnpm exec nimi-app init --adopt
pnpm run sync
pnpm run check
pnpm run build
pnpm dev
```

If `init --adopt` adds or updates any dev dependencies, run `pnpm install` once more before `pnpm run sync`. If you already created [your own starter](/start/create-an-app), keep it separate—the example is ready to run as it stands.

## Try a complete note

1. Select **Choose Model** or the model control at the top and pick a compatible text model for **Note Summarizer** (`main`) in Nimi Center. A cloud provider receives the note and may charge for generation.
2. Paste **We picked the library for Friday. Jo will book the room. Bring three sketches.** Select **Summarize**. The text appears under **Streaming Summary**.
3. When generation finishes, select **Save Note**. Find the note under **Saved Notes**. Close the app and reopen it with the same account and project. Both the note and summary should reappear.
4. Start another summary, then select **Cancel** while the text is arriving. The saved list should stay unchanged. If the model reaches its length limit, the app shows a warning and keeps **Save Note** disabled for that partial result.

## Bring the feature into your own editor

The [manifest](https://github.com/nimiplatform/nimi/blob/main/examples/apps/hello-nimi-app/nimi.app.yaml) gives the summarizer one text slot (`main`) and private storage. Keep your own app ID, scripts and development ports if you reuse its declarations.

- In [`index.html`](https://github.com/nimiplatform/nimi/blob/main/examples/apps/hello-nimi-app/index.html), keep one `<nimi-shell>` and use `<nimi-model-pill slot-id="main">` as an optional shortcut to the model picker.
- In [`src/notes-store.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/apps/hello-nimi-app/src/notes-store.ts), look at `streamNoteSummary`. Try asking for one action item per line. You can change the prompt without changing model selection. The storage code treats only a missing entry as an empty list, so a failed read cannot silently overwrite a user's notes.
- In [`src/main.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/apps/hello-nimi-app/src/main.ts), follow **Save Note**. Only a complete, nonempty result enables saving to `notes/saved.json`. Cancellation, a new account or lost access must keep late results from replacing the current note.

After making changes, rerun `pnpm run check` and `pnpm run build`, then repeat the save and cancel steps. [See how private storage works](/build/storage-and-access) or [run the same app in a browser](/start/connect-web-app#local).

## Source Basis

- [`app-tools/package.json`](https://github.com/nimiplatform/nimi/blob/main/app-tools/package.json)
- [`examples/apps/hello-nimi-app/nimi.app.yaml`](https://github.com/nimiplatform/nimi/blob/main/examples/apps/hello-nimi-app/nimi.app.yaml)
- [`examples/apps/hello-nimi-app/index.html`](https://github.com/nimiplatform/nimi/blob/main/examples/apps/hello-nimi-app/index.html)
- [`examples/apps/hello-nimi-app/src/main.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/apps/hello-nimi-app/src/main.ts)
- [`examples/apps/hello-nimi-app/src/notes-store.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/apps/hello-nimi-app/src/notes-store.ts)
- [`sdks/typescript/core/ai/config-selection.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/ai/config-selection.ts)
- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)
- [`examples/apps/hello-nimi-app/package.json`](https://github.com/nimiplatform/nimi/blob/main/examples/apps/hello-nimi-app/package.json)
