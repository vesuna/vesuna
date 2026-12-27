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
