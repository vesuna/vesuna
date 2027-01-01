# Octio market hours on Robinhood Chain

[Inspect the no-payment test](https://vesuna.app/api/statements/b3673313256b4e149ac13ab28fbfeb06). The first grant reserved 5,813 of 10,000 microdollars. While it was outstanding, a new quote for 5,813 exceeded the remaining 4,187. The second operation was denied. The caller released the first grant without signing. A dispatch grant does not prove a payment.

The [Octio guide](https://www.octio.xyz/guides/pay-per-call-apis-credit-x402.md) describes the payment protocol. This example only accepts USDG on chain 4663, with six decimals and a budget conversion of one dollar per USDG. It never switches to Base. Check the [seller address](https://www.octio.xyz/.well-known/paycheck.json) and current terms before use.

Run the isolated tests with `node --test tests/octio.test.ts`. The tests use a simulated provider and a real local ledger. The team-only script `scripts/octio-check.ts` creates a public reservation test when explicitly invoked with `--publish-hold-test`. Do not use that flag for routine tests.

For an authorized payment, use the Node adapter in `scripts/octio.ts` with a fresh caller-reported job restricted to octio, a 10000-microdollar limit and a user-controlled EIP-1193 wallet on Robinhood Chain. Pass the operator token only to the server. Call `runWithWallet({ origin, token, jobId }, wallet, from)` once. The signer must review the recipient, amount, network and expiration. The adapter caps a single authorization at 0.005813 USDG. It requests a fresh quote for the second step and never signs it, even if a lower price fits.

A failed request with no settlement header releases its hold. Transport failures and uncertain settlements require manual reconciliation before retrying. Check the receipt on chain and the job statement before publishing a paid result. Publishing a transaction hash links a public address to the run.
