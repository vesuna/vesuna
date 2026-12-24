# 0005 Live provider adapter

## Context

Every provider was an in-process test double. The next stage needs one real model provider, without making it possible to spend by accident, and without weakening the rule that a request is sent only under a ceiling.

## Decision

- One adapter for the Claude Messages API, through the official SDK, behind the existing `quote`, `dispatch`, `lookup` interface. The ledger and the runner did not change shape.
- Live calls need a complete opt-in in the environment: provider name, a fixed acknowledgment string, a key, a dated price table and a provider-wide spend cap. A partial opt-in stops the server at start.
- A live tool is a fixed prompt with a fixed output cap. Callers pick a tool by name. Free prompt text would make the input size, and so the ceiling, the caller's choice.
- The ceiling is padded counted input plus the whole output cap. Features that change the price are not requested: no tools, no caching, no fast mode and no fallback model.
- The client does not retry. The endpoint has no documented idempotency key, so a retry could be a second bill. A lost reply stays on hold and an owner can close it by hand.
- Prices are configuration with no defaults.
- A job has a mode, `simulated` or `live`, fixed at creation by its policy and repeated on every export row. The public pages only ever create simulated jobs on test doubles.
- The API address is fixed in code, so a stray environment variable cannot redirect the key.

## Consequences

- The first provider dependency in the runtime: `@anthropic-ai/sdk`, pinned.
- A statement for a live job reports computed charges. Matching them to an invoice is a manual step that has not been done.
- A provider with no lookup makes manual resolution a routine operation, so it has a route and an audit trail.
- Adding a second provider means a second adapter and a registry entry, not a change to the ledger.
