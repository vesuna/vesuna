# Can the agent afford a summary?

Review draft for the Vesuna LangChain SDK. The example checks a fixed prompt against a task budget before sending a paid request to Moth. It uses a real model catalog and simulated chat responses in tests. A paid Moth run is still pending.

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
