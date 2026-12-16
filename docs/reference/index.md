<!-- nimi-docs: {"authority":["rule.nimi.platform.core-protocol.p-arch-001a","rule.nimi.platform.app-ecosystem.p-scaf-004"],"sources":["app-tools/README.md","config/platform-canonical-capability-catalog.yaml","runtime/internal/localappop/contract.go"]} -->

# Developer reference

A note editor needs a model to summarize text, space to save a draft and permission to publish a review request. Each has a different requirement. Look up the part you are adding or debugging.

## Plan a change

| I need to… | Look up |
| --- | --- |
| Add a desktop or Web target, storage policy, Storefront v2 listing, or `pc-app-tunnel` routes | [`nimi.app.yaml` v2 fields and examples](/reference/manifest) |
| Request a model for a specific task | [Capability IDs, inputs, outputs and execution modes](/reference/capabilities) |
| Check what the App can read, invoke or share | [App Access domains, base operations and remote approval](/reference/app-access) |
| Set up a project, run checks or build a package | [`nimi-app` commands and Vite options](/reference/cli) |

## Understand a result

| What happened? | Look up |
| --- | --- |
| The request failed or the connection dropped | [Use `reasonCode` and `actionHint` to choose the next step](/reference/error-ownership) |
| A job was submitted or stopped, but the result is unclear | [Job states, `stopOutcome` and Runtime health](/reference/state-machines) |
| A field or identifier is unfamiliar | [App, AI, Agent and World terms](/reference/glossary) |

If you contribute to Nimi itself, see [Nimi Coding](/nimicoding/) and the [contributor CLI reference](/nimicoding/cli-reference).

## Source Basis

- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)
- [`app-tools/README.md`](https://github.com/nimiplatform/nimi/blob/main/app-tools/README.md)
- [`config/platform-canonical-capability-catalog.yaml`](https://github.com/nimiplatform/nimi/blob/main/config/platform-canonical-capability-catalog.yaml)
- [`runtime/internal/localappop/contract.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/localappop/contract.go)
