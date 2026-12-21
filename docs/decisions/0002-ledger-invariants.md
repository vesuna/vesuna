# 0002: Ledger invariants

## Decision

Every balance decision for a job is made inside a transaction that first locks the job row. Operation rows hold current state. An append-only `events` table holds the history, and the statement is rebuilt from that history.

**Update:** this record was written for Postgres. Since [0006](0006-sqlite-and-durable-object.md) the database runs one transaction at a time and there is no row lock. Where the text below says a transaction locks the job row, read: the transaction runs alone, so nothing else can change the job or its balance until it commits. The rules themselves are unchanged.

## Rules

- `available = limit - confirmed - held`. Operations in `reserved`, `dispatching` or `unknown` state hold their full reserved amount.
- A reservation is for the full quoted maximum. A request without an upper bound is rejected during validation.
- The pair (job, client key) is unique. A repeat with the same fingerprint returns the stored decision. A repeat with a different fingerprint is a conflict.
- A denied request is stored with a zero reservation. It keeps its denial under its key. After a limit change the work is submitted again under a new key and checked from scratch.
- The provider is never called inside a transaction. The dispatch permit moves an operation from `reserved` to `dispatching` at most once.
- A lost reply moves the operation to `unknown`. Only a provider-confirmed bill or a provider-confirmed no-charge failure ends the hold.
- A hold whose dispatch never started can be released when the job is canceled or the quote expires, because no dispatch is a known fact.
- A bill above the reservation is stored in full, an incident event is written, and the job is frozen. The available balance may go negative and is reported that way.
- Limit changes need an owner. The approval is bound to the job, the amount, the policy version at request time and an expiry. A decided amendment cannot be applied again.
- A job in another workspace is reported as not found, the same as a job that does not exist.

## Why events and rows both

Rows make the locking decision cheap and simple. Events give an ordered record that cannot be edited: triggers reject updates and deletes. A test compares the totals from both, so a drift between them fails the suite.

## Known limits

- Zero is a valid limit. Such a job blocks every request.
- Amounts are capped at one billion dollars (10^15 microdollars). That is inside the range a JavaScript number holds exactly, which matters because Durable Object storage returns integers as numbers. A larger value is refused when it is written.
- The amount of margin shown is the agreed fee minus reconciled model and tool costs. It stays unavailable while the fee is unknown, a charge is pending or an incident is open. It is not net profit.
