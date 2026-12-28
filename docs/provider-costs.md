# Public cost checks

Only the three featured team statements in `src/provider-costs.ts` use this check. An arbitrary workspace cannot make the service query the team's provider accounts. Adding a team run requires confirming ownership of each request ID. Never assume an output count for a new prediction.

Deploy the private collector with `wrangler deploy -c wrangler.costs.jsonc`. Use Worker secrets DG_PROJECT, DG_USAGE (Deepgram usage:read and billing:read) and REPLICATE_READ (Replicate API token). The public Worker has only the KV binding. Both Workers must point to the same VESUNA_COSTS namespace. Do not use production bindings for staging.

The collector has no HTTP endpoint. The cron trigger checks every five minutes and fetches provider data every 15 minutes after a complete run. Incomplete runs retry at the next trigger. It writes the reduced result to cloud-v1. Check billing.collector, billing.checkedAt and billing.rows on each public statement. Cloudflare KV updates can take time to propagate. The page refreshes once a minute while visible and when a visitor returns. Data older than 30 minutes is marked stale.

Deepgram returns a cost in response.details.usd for each successful request. If that field is absent, the check falls back to a labeled estimate using the character count and listed Aura-2 rate.

## Replicate monthly usage

Replicate provides the model charge in the monthly usage JSON from Billing. The public prediction API returns execution details. The export groups output images by model, so per-job amounts are allocations. The collector checks each prediction ID, creation time, model, success and output count. For expired media it uses the count recorded when the request completed.

Download the December usage JSON from the account that ran the three predictions. Keep the original private. Run `node scripts/import-replicate.ts /path/to/invoice.json` to validate the period, invoice ID, line type, quantity and arithmetic. Add `--publish` to replace the rate in the production KV namespace. The file modification time is the export timestamp, so use a fresh download. Only the unit price, draft flag and export timestamp go to KV. This check trusts the operator's download and cannot authenticate edited files.

A local Codex check uses the signed-in Replicate billing page to download a fresh JSON export. It needs Chrome and the authorized desktop session. Run the importer with --publish --final-only to leave a draft untouched. Only PAID or FINALIZED exports for this specific invoice can populate the separate final rate key. Unknown states require review. Both public pages read the same statement and poll every minute while visible. A late draft cannot overwrite a final rate. If a final rate differs, the comparison reports the discrepancy and preserves the ledger amounts.

The browser check is separate from Cloudflare's ongoing usage sync. The collector has no browser credentials. Without a matching invoice rate, the UI identifies the amount as an estimate. Importing an export never changes ledger charges. A new billing period requires reviewing its invoice ID, date range and covered predictions.

## Cloud browser for the December invoice

The private vesuna-replicate-invoice Worker has its own Browser Run binding and private KV namespace. Deploy with wrangler.invoice.jsonc, node compatibility and two secrets. BILLING_PAGE is the exact HTTPS invoice URL. LOGIN_KEY is a random 32-byte base64 key used to encrypt Replicate session state. The public app never receives these secrets or the private namespace. Recording is off. Limit dashboard access to trusted operators.

To start a new sign-in window, use an authenticated operator CLI.

```sh
npx wrangler kv key put start login --ttl 1500 --remote --binding VESUNA_INVOICE_PRIVATE -c wrangler.invoice.jsonc
```

At the next five-minute trigger, open Browser Run → Live Sessions in the Cloudflare dashboard and complete sign-in in Live View within nine minutes. If the account opens a different landing page, navigate to the pinned December invoice. The Worker validates the export before saving only Replicate-domain cookies, encrypted for up to seven days between successful runs. It never copies an existing desktop session. After the initial draft, the next five-minute trigger checks the saved session in a new browser. Compare lastSetup and lastAutomatic in private KV. Subsequent checks run hourly until the invoice is final or February 1, 2027 UTC. The separate usage collector keeps its own schedule.

Check the private status key and Worker logs for draft, final, wrong-invoice, login-required or export-failed. Login expiry requires a new sign-in window. Keep the desktop fallback until a real draft download and an unattended follow-up both succeed. The website uses the same validated rate keys for both paths. A final invoice takes priority, and the browser Worker removes saved session state on completion.
