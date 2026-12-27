# Public cost checks

Only the three featured team statements in `src/provider-costs.ts` use this check. An arbitrary workspace cannot make the service query the team's provider accounts. Adding a team run requires confirming ownership of each request ID. Never assume an output count for a new prediction.

Deploy the private collector with `wrangler deploy -c wrangler.costs.jsonc`. Use Worker secrets DG_PROJECT, DG_USAGE (Deepgram usage:read) and REPLICATE_READ (Replicate API token). The public Worker has only the KV binding. Both Workers must point to the same VESUNA_COSTS namespace. Do not use production bindings for staging.

The collector has no HTTP endpoint. The cron trigger checks every five minutes and fetches provider data every 15 minutes after a complete run. Incomplete runs retry at the next trigger. It writes the reduced result to cloud-v1. Check billing.collector, billing.checkedAt and billing.rows on each public statement. Cloudflare KV updates can take time to propagate. The page refreshes once a minute while visible and when a visitor returns. Data older than 30 minutes is marked stale.

Deepgram uses response.details.usd if present. When usage:read returns only usage, Vesuna sums the Aura-2 speech segment character counts and applies the published pay-as-you-go price. Replicate checks the prediction ID, model and result, then multiplies the output count by the current FLUX Schnell rate. If media expired, the result identifies previously captured output counts. These estimates may differ from invoiced charges. Missing logs or unrecognized pricing return an incomplete check. No check changes the ledger or runs a model.
