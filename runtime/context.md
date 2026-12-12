# Runtime context

Navigation for AI tools. Start with [repository guidance](../AGENTS.md) and [Runtime boundaries and checks](AGENTS.md).

| Task | Entry point |
| --- | --- |
| Develop the Go daemon or CLI | [Source development](README.md#source-development) and the [root scripts](../package.json). For an installed binary, see [released binary](README.md#released-binary-first). |
| Trace a failing operation | Match the observed call to a [Runtime service](README.md#runtime-surface) and its owning package. See [tests](README.md#tests) for prerequisites. |
| Review or change catalog source | [Catalog source rules and drift checks](catalog/source/AGENTS.md) |
| Resolve product semantics or edit authority | [Canonical authority](../.nimi/spec) and [authoring methodology](../.nimi/methodology/authority-authoring.yaml) |
