# Zolva research on Robinhood Chain

[Inspect the reservation check](https://vesuna.app/api/statements/3c8377be800048b5a6a7d24fbe4571e1). This check uses fresh x402 v2 quotes for a scan and three example markets (NVDA, ETH and BTC). It releases the holds without signing. The markets are fixed examples. No trading or paid analysis takes place in this check.

## Run the automated tests

Use Node.js 24 or later. After npm ci, run `node --test tests/zolva.test.ts`. A local ledger controls a simulated Zolva seller. No wallet is needed.

## Paid workflow

The [Zolva API](https://zolvaagent.app/docs/premium-api) charges 0.02 USDG for a scan and 0.03 USDG for one backtest at the prices this example accepts. The example budgets one USD per USDG, with six decimal places. It refuses changed quotes. Each purchase requires a separate, short-lived USDG transfer authorization on chain 4663.

Create a new caller-reported job with provider `zolva` and limitMicros `100000`. Call `research(job, from, sign)` from scripts/zolva.ts on the operator's machine. Keep the operator token on the server. The signing callback should check the wallet account and chain before displaying the typed data to the owner. Never paste a private key or signature into a chat.

The scan ranks markets by 48-hour z-score, lowest first. Each of the first three distinct symbols gets its own 30-day mean reversion quote. The third backtest would take the total to 0.11 USDG. Vesuna must deny its reservation before signing. The adapter also stops if the ledger unexpectedly allows the last call.

Before recording any cost, the adapter checks a successful transaction receipt for a matching USDG transfer from the payer to the Zolva recipient. If a payment was submitted but the response or receipt is missing, keep the hold and reconcile before another attempt. Never issue a replacement signature while settlement is uncertain. Publishing a statement with transaction hashes makes the wallet address discoverable.
