# Live provider

One real provider adapter exists: the Claude Messages API through the official SDK. It is off by default.

**State today: built and tested against a local stand-in. It has never sent a request to the real API.** No key has been used, no charge has been made, and no charge has been compared with an invoice. Everything below describes the code and its tests, not an observed live run.

## What it does

A workspace job created under the `live-model-brief` policy has mode `live`. Its operations name the provider `anthropic` and a tool from a fixed list. For each operation:

1. **Quote.** The fixed prompt is counted once with the provider's token-count endpoint, which is not billed. The count is padded by 5 percent plus 64 tokens, because the provider describes the count as an estimate. The ceiling is the padded input plus the tool's whole output cap, at the configured prices, rounded up to a microdollar. Thinking tokens count toward the output cap, so they are inside the ceiling. If the count fails, or the input is above 50,000 tokens, there is no ceiling and the ledger refuses the request.
2. **Reserve.** The ledger reserves the full ceiling or blocks the request, exactly as it does for a test double.
3. **Provider cap.** Before sending, confirmed charges plus open holds for the provider across all jobs are compared with `LIVE_SPEND_CAP_USD`. Above the cap, nothing is sent and the hold is released with `provider_spend_cap_reached`.
4. **Dispatch.** One request is sent. The client never retries.
5. **Settle.** The charge is computed from the token usage in the reply and the configured prices. The unused part of the hold is released. A charge above the ceiling is recorded in full and freezes the job.

## How each requirement is met

The questions come from [live-adapter-requirements.md](live-adapter-requirements.md).

| Requirement | Answer for this adapter | Verified how |
| ----------- | ----------------------- | ------------ |
| Hard upper bound | Output is capped by `max_tokens`. Input is counted, then padded. No tools, caching, fast mode or fallback model are requested, so nothing else adds to the price | Local test asserts the request body and the ceiling arithmetic. Not verified against a real bill |
| Idempotency | The provider documents no client idempotency key for this endpoint (documentation search on 2026-12-20). The adapter therefore sends once and never retries | Local test: a server error is one request |
| Usage lookup | None for a single request. `lookup` returns no record, so a lost reply stays on hold | Local test. An owner closes it by hand, see below |
| Cancellation | Not used | Not applicable |
| Data policy | Prompts are fixed, public text. No customer data is sent. The provider's retention terms have not been reviewed for this project | Owner review needed |
| Account spending cap | Not set by this code. The provider-side limit must be set in the provider console | Owner action |
| Price changes | Prices are configuration with a checked-on date. The code cannot detect a change | Owner action |

## Known gaps

- **The charge is arithmetic, not an invoice.** It is usage multiplied by a price table that a person typed in. A wrong price, a pricing rule this code does not know about, or tax would make the statement differ from the bill. Every live statement says so in its notice.
- **The token count is an estimate.** The padding makes an overrun unlikely, not impossible. An overrun is caught at settlement and freezes the job.
- **A refusal is a normal reply.** If the model declines, usage is still reported and charged at the computed amount. Whether the provider bills a refusal differently has not been checked.
- **The model's answer is discarded.** The adapter returns only the outcome and the cost. Nothing stores or returns the text, so this integration proves the cost control around a real call and nothing about usefulness.
- **Rate-limit and overload replies.** A 429 is treated as not charged. A 5xx or a dropped connection is treated as unknown and stays on hold.
- **Other deployments of the same key.** The provider cap counts only what this database recorded.

## Closing a lost request by hand

`POST /v1/jobs/{id}/operations/{operationId}/resolution`, owner only, for an operation in the `unknown` state. The owner reads the provider's usage page and sends either `{"outcome":"charged","chargedMicros":"7000","providerRequestId":"..."}` or `{"outcome":"no_charge"}`. The event carries the owner's id.

## Before the first paid call

1. The owner approves a maximum test spend and a time window in writing.
2. A dedicated provider workspace and key are created for this test, with a spending limit in the provider console at or below that amount.
3. Prices for the chosen model are copied from the provider's price page and dated.
4. `LIVE_SPEND_CAP_USD` is set at or below the approved amount.
5. One operation is run. Its computed charge is compared with the provider's usage record for that request, and the difference is written down.
6. Only then is `testedLiveIntegrations` on `/status` allowed to list anything.

## Trying it without spending

```bash
npm test
```

`tests/live-adapter.test.ts` starts a stand-in for the provider on loopback and runs the real SDK against it: quote, dispatch, settlement, a blocked request, a lost reply, rejections, an overrun, the provider cap, and the proof that the public example pages never reach the live provider.
