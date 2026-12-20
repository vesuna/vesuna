# 0001: Runtime and local database

## Decision

TypeScript on Node.js, run directly with Node's built-in type stripping. Postgres for storage. For local work and tests, a disposable Postgres started from the `embedded-postgres` npm package.

## Why

- The ledger depends on row locks and real transactions. A test double for the database would not prove the concurrency rule, so tests run against an actual Postgres server with several connections.
- Running `.ts` files directly removes a build step and a bundler from the first stage. `tsc --noEmit` still type-checks everything. The code avoids syntax that cannot be stripped (enums, parameter properties).
- The embedded server needs no system install and no container runtime. One command starts it, migrates it and deletes it.

## Tradeoffs

- `embedded-postgres` publishes only prerelease version tags. The pinned build ships the Postgres 18.7 server binaries. A hosted environment should use a managed Postgres and be verified there separately.
- The embedded package runs one install script, which recreates symlinks inside its own folder. It is allowed explicitly in `package.json`.
- Native type stripping needs a recent Node.js. The minimum is stated in `package.json`.
