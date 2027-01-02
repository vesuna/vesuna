[![Vesuna. Give AI autonomy. Keep the authority.](docs/assets/vesuna-banner.png)](https://vesuna.app/)

# Vesuna

[![CI](https://github.com/vesuna/vesuna/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/vesuna/vesuna/actions/workflows/ci.yml)
[![Registry checks](https://github.com/vesuna/vesuna/actions/workflows/identity.yml/badge.svg?branch=main)](https://github.com/vesuna/vesuna/actions/workflows/identity.yml)
[![Deployment checks](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fvesuna.app%2Fapi%2Fproof&query=%24.status&label=Vesuna%20Proof&color=316e79)](https://vesuna.app/proof)
[![MIT license](https://img.shields.io/github/license/vesuna/vesuna?label=license&color=637358)](LICENSE)

[![LangChain on npm](https://img.shields.io/npm/v/vesuna-langchain?label=LangChain&logo=npm&color=b95937)](https://www.npmjs.com/package/vesuna-langchain)
[![OpenAI Agents on npm](https://img.shields.io/npm/v/vesuna-openai-agents?label=OpenAI%20Agents&logo=npm&color=b95937)](https://www.npmjs.com/package/vesuna-openai-agents)
[![Vercel AI on npm](https://img.shields.io/npm/v/vesuna-vercel-ai?label=Vercel%20AI&logo=npm&color=b95937)](https://www.npmjs.com/package/vesuna-vercel-ai)

[![Official MCP Registry listing for app.vesuna/vesuna](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fregistry.modelcontextprotocol.io%2Fv0.1%2Fservers%2Fapp.vesuna%252Fvesuna%2Fversions%2Flatest&query=%24.server.name&label=MCP%20Registry&color=426b9a)](https://registry.modelcontextprotocol.io/v0.1/servers/app.vesuna%2Fvesuna/versions/latest)
[![Robinhood Chain 4663](https://img.shields.io/badge/Robinhood%20Chain-4663-c5d779)](https://robinhoodchain.blockscout.com/tx/0x604593d2b3dabbf7eb6df7b36ad71bc36fd40d746e064b049f5596c290610a94)
[![ERC-8004 agent 28834](https://img.shields.io/badge/ERC--8004-agent%20%2328834-7457a5)](https://vesuna.app/.well-known/agent-registration.json)

[![Vesuna on Glama](https://glama.ai/mcp/connectors/app.vesuna/vesuna/badges/score.svg)](https://glama.ai/mcp/connectors/app.vesuna/vesuna)
[![MCPtry live health and ranking](https://mcptry.com/badge/app.vesuna/vesuna)](https://mcptry.com/servers/app.vesuna/vesuna)
[![Vesuna publisher on ClawHub](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fclawhub.ai%2Fapi%2Fv1%2Fskills%2Fvesuna&query=%24.owner.handle&label=ClawHub&color=305d4f)](https://clawhub.ai/vesuna/skills/vesuna)

[![Vesuna on HEY Research Lab](https://heyresearch.xyz/api/badge/vesuna)](https://heyresearch.xyz/project/vesuna?utm_source=badge&utm_medium=readme)

**The spending control layer for AI agents.** Give each task a budget across providers. Before a tool runs, Vesuna reserves its maximum cost or blocks the request. A retry with the same request ID skips the callback.

**$VESUNA on Robinhood Chain (4663)** · [`0x1989286455d0a3b338419d61402fe30d80cc4239`](https://robinhoodchain.blockscout.com/address/0x1989286455d0a3b338419d61402fe30d80cc4239) · [Official links](https://vesuna.app/links)

[Website](https://vesuna.app/) · [Agent spend simulator](https://vesuna.app/simulator) · [Docs](https://vesuna.app/docs) · [Developers](https://vesuna.app/developers) · [Examples](examples/) · [Proof](https://vesuna.app/proof) · [Registration records](docs/identity.md)

## Compare spending across live jobs

Open **Jobs** with a linked owner wallet and select **90-day spending by provider**. The [optional report](https://vesuna.app/docs#holder-report) checks for at least 100,000 $VESUNA on Robinhood Chain each time you request it. It shows charges reported by your backend, request counts and blocked requests. At 1,000,000 tokens it adds three 30-day periods. At 10,000,000 it also ranks jobs by cost and exports all matching jobs as JSON. Budget controls and individual job statements work at any balance.

## Try the SDKs without an account

Run `npm ci` at the repo root with Node.js 24+. Choose a project and run its command.

| Project | Command |
| --- | --- |
| [LangChain invoice lookup](examples/langchain/) | `npm run example:langchain` |
| [OpenAI Agents ticket routing](examples/openai-agents/) | `npm run example:openai-agents` |
| [Vercel AI delivery quotes](examples/vercel-ai/) | `npm run example:vercel-ai` |

A duplicate request skips the callback. The next step exceeds the budget. Append `-- --raise` to see that step succeed in a new job. [How the examples work](examples/README.md).

## Install a tool adapter

[Try a budget check](https://vesuna.app/docs#frameworks) with a local callback, then [see usage by SDK](https://vesuna.app/proof#sdk-usage).

[Choose a package](https://vesuna.app/developers#frameworks) for LangChain, OpenAI Agents SDK or Vercel AI SDK. Install it from npm and [wrap your own tool](https://vesuna.app/docs#frameworks). Each package includes TypeScript declarations.

## Test agent tools locally

With Node.js 24 or later, run `npm ci` and `npm run frameworks`. The examples use LangChain, OpenAI Agents SDK and Vercel AI SDK with a local ledger and simulated provider. No keys required. [Use the adapters and inspect the live runs](docs/frameworks.md).

## Try a provider integration

[Run the free sandbox](https://vesuna.app/developers#runner) or [connect Cloudflare Workers AI with Node.js](docs/provider-starters.md). The live example classifies one ticket, accounts for token usage and blocks the next reservation. [Inspect the team statement](https://vesuna.app/proof?run=cd6dc60601ae4a4bb14d09bef7d167c0#workspace-records).

## Try one client report

Start the local server as described below. Open `/example` and try the $0.50 budget. The first two simulated charges total $0.43. The last request needs $0.10, so its statement shows zero sends. Try $0.53 to compare a separate job.

Open `/review` to keep the same job and test the owner's decision. Approval changes the limit. A separate retry checks the price again before sending. At `/developers`, run both budgets against the example API and follow the Node.js example to route individual operations through a local workspace. Only calls routed through Vesuna count toward the job.

## Use it

Open a workspace at `/dashboard` on a server with sign-up switched on, or with one request:

```bash
curl -s -X POST https://vesuna.app/v1/workspaces -H 'content-type: application/json' -d '{"name":"My agency"}'
```

The answer holds an owner token and an operator token, each shown once. Give the operator token to your agent's code. Create a job with a limit, then before every paid request ask `POST /v1/jobs/{id}/reservations` with the most the request can cost. If the answer is `allowed`, make the request with your own provider key and report the charge to `.../settlement`. If it is `blocked`, do not make it. Vesuna never calls your provider and never holds your keys or your money. The routes are in [docs/api.md](docs/api.md).

The limit holds only for requests your code asks about first. The charge recorded is the one your code reports.

## Status

What exists today:

- A SQLite ledger with reservations, exactly-once settlement, owner-only limit changes and an append-only event journal.
- An HTTP API: anonymous example routes that replay one scenario, and a token-protected workspace API for jobs, operations, limit approvals and statements.
- A signed-out web page that compares separate jobs at different limits, with a printable statement and JSON and CSV downloads.
- A second signed-out page, `/review`, that keeps one job: its third call is blocked three cents short, the operator asks for a higher limit or picks a cheaper route, a simulated owner approves or refuses, and the statement shows all of it under one job ID. Routes, models, questions and the dataset on that page are labeled fixtures.
- Statements with provider failure text withheld and spreadsheet formulas made inert.
- A reconciler that resolves lost replies from the provider's record without sending a request again.
- A command-line replay of the same scenario.
- Automated tests against a real SQLite database, including concurrency, HTTP and browser tests, and a proof page built from the recorded results of the commit being served.
- A Cloudflare build: a Worker in front of one Durable Object that owns the database and runs the same request handler. The hosted example pages use simulated prices.
- Workspaces anyone can open over HTTP when the server allows it, with an owner token and an operator token, and caller-reported jobs: your code reserves before each paid request, calls the provider itself, and reports the charge. A console page at `/app` does the same by hand.
- An opt-in adapter for one real model provider, with a quoted ceiling per request, a provider-wide spend cap and a `live` job mode. It is tested against a local stand-in and has never called the real API.
- A container image definition for running the Node server yourself, with the SQLite file on a volume, and an admin command that creates a workspace and issues tokens. Neither has been run on a host, and the image has not been built since the move to SQLite.

What does not exist: a live call that was actually made, a comparison of any charge with a provider invoice, email or password accounts (a workspace is its two tokens), any check of a reported charge against a provider, and any measured customer use. By default every provider is an in-process test double with simulated prices, no request leaves your machine, and nothing here charges anyone. The full list is in [docs/limitations.md](docs/limitations.md).

## Quick start

Requires Node.js 24 or newer. No database install is needed: the code uses Node's built-in SQLite, and the replay keeps its database in memory.

```bash
npm ci
npm run replay -- --cap 0.50
npm run replay -- --cap 0.53
```

With a $0.50 limit the third request is blocked before dispatch: it could cost up to $0.10 and $0.07 is left. With $0.53 the same request goes through. Add `--json` for machine-readable output with amounts in integer microdollars. A sample of each is in [docs/examples](docs/examples).

These amounts are a illustration with simulated prices. They are not real tariffs and not a measurement of savings.

## Run the example page and the API

```bash
npm run dev
```

It serves `http://127.0.0.1:8787` with the database in memory, so everything is gone when the process exits. Every environment variable is listed in [docs/configuration.md](docs/configuration.md). Open that address for the comparison page and `/review` for the owner-review page. `/status` lists what this build can and cannot do, and `/proof` shows the recorded checks. Routes, request shapes and limits are in [docs/api.md](docs/api.md).

## Three kinds of result

They are kept apart everywhere: in the API, on statements, on `/status` and in these documents.

| Kind | What it is | Where it shows |
| ---- | ---------- | -------------- |
| Simulated | Simulated jobs on test doubles with invented prices | Mode `simulated`, the notice on every statement row, the example pages |
| Internal checks | This repository's own test runs on a developer machine or in CI, including the local Workers runtime | `/proof` and the evidence file, labeled local integration |
| Real usage | Jobs in mode `live` that reached a real provider | Mode `live` on statements. None exists today |

There are no customers and no usage figures, and nothing in this repository reports any.

## Checks

```bash
npm run check
```

Runs lint, a scan for secrets and private paths, the type check and the full test suite. Each test file opens its own in-memory SQLite database. Test names that start with a case ID such as `C07` map to the 34 acceptance cases in [evidence/cases.json](evidence/cases.json).

The browser tests drive an installed Google Chrome. Without Chrome they are skipped and reported as skipped.

```bash
npm run cf:check
```

Runs the Cloudflare build in the local Workers runtime. No account is needed and nothing is deployed. It runs six engine checks inside a Durable Object (among them two workers racing for the last of a budget), then starts the real Worker and checks the example job over HTTP at four budgets: $0.50 blocked with $0.07 left, $0.53 completed with $0.00 left, $0.44 blocked with $0.01 left, $0.60 completed with $0.07 left.

Last local results: `npm run check` passed 196 of 196 tests with 0 skipped. `npm run cf:check` passed 8 of 8 engine checks, including 100 race trials with 0 violations, and every example check. These are results on a developer machine. On the host, the two check scripts (`scripts/example-check.ts` and `scripts/workspace-check.ts`) passed against https://vesuna.app on 2026-12-24. No load, eviction or rollback test has run there. Load and rollback were rehearsed in the local Workers runtime on 2026-12-25; see [docs/rollback.md](docs/rollback.md).

## Evidence

```bash
npm run evidence
```

Runs the suite once more and writes `artifacts/evidence/latest.json` and `latest.md`: one row per test and one result per acceptance case, with the commit they ran on. It needs Chrome and fails without it. The command exits non-zero unless all 34 cases passed.

`/proof` reads that file. It shows a pass only when the file is for the exact commit the server is running, the working tree is clean now and was clean during the run, every case has exactly one row that matches its test rows, and nothing failed or was skipped. The server checks its own commit and tree on each request, and works out the case results again from the test rows. Otherwise it says pending, stale, incomplete, failed or invalid, and lists why. The file is not committed, because committing it would change the commit it describes. CI uploads it as a build artifact.

These results are local integration tests against test doubles. They are not a hosted test, a live provider test or a customer result. The evidence run has not been repeated since the move from Postgres to SQLite.

To keep data between runs for manual work, point the server at a file:

```bash
DATABASE_PATH=./ledger.db npm start
```

The admin command reads the same variable. A full example is in [docs/examples/workspace-walkthrough.md](docs/examples/workspace-walkthrough.md).

## How the limit works

```
available = approved limit - confirmed charges - open reservations
```

1. A request arrives with a client key and a quoted maximum cost. A request with no upper bound is refused.
2. In one database transaction the job is read, the key is checked, and the request either reserves its full maximum or is denied. The database runs one transaction at a time, so no other request can change the balance in between. The same key with the same payload returns the stored decision. The same key with a different payload is a conflict.
3. Right before the provider is contacted, the job and quote are checked again. Dispatch is granted at most once per operation.
4. A confirmed bill settles the reservation once and releases the unused part. A confirmed no-charge failure releases all of it.
5. If the reply is lost, the amount stays on hold until the provider confirms what happened. The request is not sent again automatically.
6. A bill above the reservation is recorded in full, and the job is frozen for review.
7. Anyone on the job can ask for a higher limit. Only a workspace owner can approve it, and the approval is tied to the job, the amount, the policy version and an expiry.

A blocked request has no cost in the ledger. Its quoted maximum is a ceiling on one request, so it is never added to a total and never described as money saved.

Reviewing the code? Start with [docs/evaluating.md](docs/evaluating.md).

More detail: [scope](docs/scope.md), [architecture](docs/architecture.md), [API](docs/api.md), [threat model](docs/threat-model.md), [limitations](docs/limitations.md), [design decisions](docs/decisions), [configuration](docs/configuration.md), [deployment](docs/deployment.md), [live provider](docs/live-provider.md), [requirements for a live adapter](docs/live-adapter-requirements.md), [release manifest](release-manifest.json).

## Layout

| Path            | Contents                                                                                |
| --------------- | --------------------------------------------------------------------------------------- |
| `src/core`      | Money rules, types and the statement derived from events. No database or provider code. |
| `src/ledger`    | SQLite schema and transactions: reserve, dispatch permit, settle, release, amend.       |
| `src/cloudflare` | The Worker, the Durable Object that holds the service, and its storage driver.         |
| `src/adapters`  | Provider interface, the in-process test double, the live adapter and the spend cap.     |
| `src/config.ts` | The live provider opt-in, read from the environment.                                    |
| `src/admin.ts`  | Operator command for the Node server: schema version, create a workspace, issue a token. |
| `src/fixtures`  | The market brief example scenario.                                                      |
| `src/runner.ts` | Runs one request: decide, dispatch outside any transaction, settle.                     |
| `src/cli.ts`    | The replay command.                                                                     |
| `src/api`       | HTTP routes, sessions, tokens and static file serving.                                  |
| `src/proof.ts`  | Rules that decide what the proof page may say.                                          |
| `web`           | The example, status and proof pages. Plain HTML, CSS and scripts.                       |
| `evidence`      | The acceptance case list.                                                               |
| `scripts`       | Evidence run, repository scan, Cloudflare build and check, example check.               |
| `tests`         | Automated tests, and the engine checks that run on both database engines.               |
| `wrangler.jsonc` | Configuration of the Cloudflare deployment.                                            |

## License

The code and documents are under the [MIT License](LICENSE).

The font files in `web/assets` are under the SIL Open Font License; their texts are in [docs/licenses](docs/licenses). The name Vesuna and its mark identify this project and are not licensed for reuse as your own brand.
