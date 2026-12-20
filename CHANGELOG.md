# Changelog

Nothing has been released. Entries describe local work in the order it was done.

## Unreleased

### Added

- Release documents: architecture, threat model, limitations, rollback, release checklist, security and contributing notes.
- A repository scan for secrets, private paths and banned characters, run as part of `npm run check`.
- Per-case evidence: `npm run evidence` records every test and all 24 acceptance cases for one commit. `/api/proof` and `/proof` report that record and refuse to show a pass when it is stale, incomplete, duplicated or failing.
- CI workflow that lints, type-checks, replays the scenario, runs the suite and keeps the evidence file.
- The signed-out sandbox page, a status page and a proof page, served by the API process.
- `GET /api/sandbox/scenario`.
- HTTP API: anonymous sandbox with sessions, CSRF and idempotency; workspace API with tokens, policies, approvals and reconciliation; redacted JSON and CSV statements.
- Reconciler that settles or releases unknown outcomes from the provider's record.
- Ledger, money rules, provider test doubles and the command-line replay.

### Fixed

- The run comparison no longer makes the page scroll sideways at 320 pixels wide. Found by the browser test for that width.
- A statement with no blocked request no longer prints an empty value as text. Found in the first full-page capture, now guarded by a test.
