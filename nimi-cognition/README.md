# nimi-cognition

A companion can use a remembered preference to help with a task while the app keeps its own business data. This Go module runs inside Runtime and stores two kinds of local information for each agent.

- **Long-term memory** — `memoryv1.Core` records, recalls, corrects and forgets memories.
- **Agent Source** — The typed source store ingests, inspects, searches and deletes material tied to a specific snapshot.

If you are writing an app, start with [agent permissions and tasks](https://docs.nimi.ai/platform/agents). Runtime checks access before calling Cognition. App task scheduling, tools and working state stay with the app. Knowledge is inactive in V1.

## V1 composition

Runtime initializes both stores together and closes them on shutdown.

```go
owner, err := cognition.NewV1Owner("/path/to/runtime-cognition")
if err != nil {
	panic(err)
}
defer owner.Close()

memoryCore := owner.MemoryCore()
sourceBridge := owner.SourceBridge()
```

`V1Owner` is not App-callable. Runtime remains responsible for LocalAgent
identity, authorization, committed events, transactional outbox custody, AI
jobs, context composition, and final Conversation commit. Cognition alone
commits canonical long-term Memory effects.

The fresh durable layout is intentionally separate and bounded:

- `cognition-memory-v1.sqlite3` contains the canonical Memory store and its
  independent FTS/vector derived indexes.
- `cognition-agent-source-v1.sqlite3` contains only the three typed Agent
  Source tables.

There is no legacy `cognition.sqlite` schema or automatic migration path in
the V1 production composition.

## Build

```bash
go build ./...
go test ./...
go vet ./...
```

Product authority remains under `.nimi/spec/**`; this package README is only
an implementation guide.
