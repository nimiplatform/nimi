<!-- nimi-docs: {"authority":["definition.nimi.runtime.agent-participation.presentation-profile-plane","rule.nimi.runtime.agent-participation.r195"],"sources":["proto/runtime/v1/agent_presentation.proto","runtime/internal/services/runtimeagent/presentation_asset_store.go"]} -->

# Check a Live2D package

The base product does not include Cubism Core. Choose a receiving app with support for your model and confirm the conditions for using the model, editor and playback components. Keep the original authoring project separately.

## Prepare the runtime archive

- Use a ZIP file with one `.model3.json` descriptor, version 3 or later. Include the referenced `Moc` file, every texture and any referenced motion, sound, expression, physics or pose files.
- Resolve dependencies relative to the descriptor. Use unique paths inside the archive. Exclude absolute paths, links and references outside the archive.
- Keep the archive within 64 MiB, 512 entries and 128 MiB expanded. The descriptor is limited to 2 MiB.

Runtime checks archive structure and referenced files. The receiving app still needs to load the model, validate its actual controls and exercise the intended motions. Check blinking, speech, expression mixing and return to rest in that app. A readable archive cannot establish rendering support or permission to redistribute the model.

## Source Basis

- [`.nimi/spec/runtime/agent-participation.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/agent-participation.authority.yaml)
- [`proto/runtime/v1/agent_presentation.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/agent_presentation.proto)
- [`runtime/internal/services/runtimeagent/presentation_asset_store.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/services/runtimeagent/presentation_asset_store.go)
