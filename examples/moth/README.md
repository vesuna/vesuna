# Can the agent afford a summary?

Review draft for the Vesuna LangChain SDK. The example checks a fixed prompt against a task budget before sending a paid request to Moth. It uses a real model catalog and simulated chat responses in tests. The paid check below used a separate production job.

## One paid completion on January 2, 2027

At 13:43:37 UTC, the Vesuna team called claude-sonnet-4.6 through Moth with streaming off and a 50-token output cap. Moth returned 46 input tokens and 28 output tokens. The job started with 1,725 microdollars.

| Observation | USD |
| --- | ---: |
| Reserved before the call | $0.001275 |
| Moth response header | $0.000200 |
| Decrease in Moth balance | $0.000200 |
| Increase in Moth usage spend | $0.000200 |
| Vesuna settlement | $0.000200 |
| Released from the hold | $0.001075 |
| Remaining job budget | $0.001525 |

The application reported the charge to Vesuna. We compared the response with [Moth usage](https://docs.runmoth.ai/reference/usage) before and after the call. The request count increased by one and the token deltas matched. This check covers one call. It does not verify an invoice or an ongoing billing feed.

[Inspect the recorded fields and usage changes](paid.json) or [read the public Vesuna statement](https://vesuna.app/api/statements/b71b2ea40db04895bffaeb33f7fd9556). The statement uses the completion ID. The recorded response also includes Moth's request ID. The file excludes credentials, account balances and message content.

## Try it without a key

From the repository root with Node.js 24.2 or newer and the project dependencies installed, run these commands.

```sh
node examples/moth/summary.ts
node --test tests/moth.test.ts
```

The first command reads [Moth's model catalog](https://api.runmoth.ai/v1/models) and estimates two holds. The tests run a real local Vesuna ledger and a mock Moth endpoint. [Read the tests](../../tests/moth.test.ts) or [inspect the LangChain tool](summary.ts).

## Why the smaller request fits

Suppose a lookup has consumed 3,000 of 4,725 microdollars. The agent has 1,725 left. Using fixed test rates of $1.35 per million input tokens and $6.75 per million output tokens, the same 1,000-token input allowance yields these results.

| Output cap | Hold in microdollars | Decision |
| --- | ---: | --- |
| 500 | 4,725 | Block before dispatch |
| 50 | 1,688 | Allow one call |

The test starts with the remaining 1,725. Its simulated response reports 941 microdollars in `moth-charged-micros`. Vesuna settles 941, releases 747 and leaves 784 available. Replaying the request does not send another chat call.

The live estimator reads current prices and rounds up once. A token estimate is only as reliable as its assumptions. Check the full input including chat formatting, model pricing, minimum charges and any other fees before use. The example assumes a fixed short prompt, no tools, no extra fees and at most 1,000 input tokens. Recalculate the bound before changing the prompt.

## Optional paid call

Use a dedicated caller-reported Vesuna job restricted to provider `moth`. Set VESUNA_OPERATOR_TOKEN, VESUNA_JOB_ID, VESUNA_REQUEST_ID and MOTH_API_KEY in the server environment. Use a stable request ID of 8 to 128 letters, digits, hyphens or underscores per operation. Keep credentials out of source control.

```sh
node examples/moth/summary.ts --live
```

This can send one paid non-streaming completion with a 50-token cap if the job allows it. It does not automatically retry. Check the operation before rerunning, including after a rate change. The receipt is caller-reported. If the header is missing, malformed or above the hold, or the completion ID is unavailable, reconcile with Moth before releasing funds or trying again. A hold cannot undo a charge the provider already made.
