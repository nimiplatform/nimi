# Desktop context

Navigation for AI tools. Start with [repository guidance](../../AGENTS.md) and [Desktop boundaries and checks](AGENTS.md).

| Task | Entry point |
| --- | --- |
| Launch or verify Home | [Development](README.md#development), [root scripts](../../package.json) and [real product acceptance](../../.agents/skills/nimi-app-acceptance/SKILL.md) |
| Trace a Home interaction | [Renderer](src/shell/renderer) and [tests](test). For host behavior, follow the affected bridge to [Electron main and preload](src-electron). |
| Choose a Desktop check | [Validation](README.md#validation--testing) and [package scripts](package.json) |
| Resolve product semantics or edit authority | [Canonical authority](../../.nimi/spec) and [authoring methodology](../../.nimi/methodology/authority-authoring.yaml) |
