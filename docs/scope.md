# Scope

## What this is

A controller for the cost of one client deliverable. One job has one spending limit. Every paid request made for that job is checked against the limit before it is sent, and every charge is tied back to the job in a statement.

The buyer is an agency owner who quotes a fixed fee. The operator is the person running the job.

## In scope for the current stage

- Money rules: integer microdollars, one currency (USD), exact parsing, upward rounding of provider estimates.
- A transactional ledger: jobs, operations, reservations, settlement, release, owner-approved limit changes.
- An append-only event journal and a statement derived from it.
- A command-line replay of one example scenario using in-process test adapters.
- An HTTP API over the ledger, with anonymous example routes, a workspace API, statement export and reconciliation.
- A signed-out web page for the example job, plus status and proof pages.
- Recorded evidence per acceptance case, and a proof route that reports it for the commit being served.

## Out of scope for the current stage

- Real providers, credentials, paid calls.
- Hosted deployment.

## Out of scope for the product

Tokens, custody, swaps, bridges, wallets that hold or move funds, yield and payment signing. Wallet sign-in is inside the scope only as a way to prove who is at the console: it signs a text, never a transaction, and the product reads no balance and gates nothing on holdings.

## Boundary of the guarantee

The limit covers requests routed through the controller. A call made directly with a separate provider key is outside it. The controller can only promise a ceiling when the provider gives a bounded maximum price for the request. An estimate is not enough, so unbounded quotes are refused.
