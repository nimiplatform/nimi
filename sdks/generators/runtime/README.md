# Runtime Generator

If you need to change a message or RPC, start in [the Runtime protocol definitions](../../../proto/). For a change to how app authors call the SDK, start in [the TypeScript SDK](../../typescript/).

Runtime TypeScript clients, auth-posture maps, and wire codecs are generated from
`proto/runtime/v1/*.proto`. Typed public facades are hand-authored under
`sdks/typescript/runtime/**` and verified by their nearest owner tests; the core
generator only projects the Runtime wire contract.
