# Public cost checks

Only the three featured team statements in `src/provider-costs.ts` use this check. An arbitrary workspace cannot make the service query the team's provider accounts. Adding a team run requires confirming ownership of each request ID. Never assume an output count for a new prediction.

Deploy the private collector with `wrangler deploy -c wrangler.costs.jsonc`. Use Worker secrets DG_PROJECT, DG_USAGE (Deepgram usage:read and billing:read) and REPLICATE_READ (Replicate API token). The public Worker has only the KV binding. Both Workers must point to the same VESUNA_COSTS namespace. Do not use production bindings for staging.

The collector has no HTTP endpoint. The cron trigger checks every five minutes and fetches provider data every 15 minutes after a complete run. Incomplete runs retry at the next trigger. It writes the reduced result to cloud-v1. Check billing.collector, billing.checkedAt and billing.rows on each public statement. Cloudflare KV updates can take time to propagate. The page refreshes once a minute while visible and when a visitor returns. Data older than 30 minutes is marked stale.

Deepgram returns a cost in response.details.usd for each successful request. If that field is absent, the check falls back to a labeled estimate using the character count and listed Aura-2 rate.

## Replicate monthly usage

Replicate provides the model charge in the monthly usage JSON from Billing. The public prediction API returns execution details. The export groups output images by model, so per-job amounts are allocations. The collector checks each prediction ID, creation time, model, success and output count. For expired media it uses the count recorded when the request completed.

Download the December usage JSON from the account that ran the three predictions. Keep the original private. Run `node scripts/import-replicate.ts /path/to/invoice.json` to validate the period, invoice ID, line type, quantity and arithmetic. Add `--publish` to replace the rate in the production KV namespace. The file modification time is the export timestamp, so use a fresh download. Only the unit price, draft flag and export timestamp go to KV. This check trusts the operator's download and cannot authenticate edited files.

The paused desktop fallback uses the signed-in Replicate billing page to download a fresh JSON export. It needs Chrome and the authorized desktop session. Run the importer with --publish --final-only to leave a draft untouched. Only PAID or FINALIZED exports for this specific invoice can populate the separate final rate key. Unknown states require review. Both public pages read the same statement and poll every minute while visible. A late draft cannot overwrite a final rate. If a final rate differs, the comparison reports the discrepancy and preserves the ledger amounts.

The browser check is separate from Cloudflare's ongoing usage sync. The collector has no browser credentials. Without a matching invoice rate, the UI identifies the amount as an estimate. Importing an export never changes ledger charges. Only December evidence can update the three original public reports. Publishing a new report requires mapping its predictions to the correct period.

## Monthly Replicate sync

The private vesuna-replicate-invoice Worker has its own Browser Run binding and private KV namespace. Deploy with wrangler.invoice.jsonc, node compatibility and two secrets. BILLING_PAGE is the exact HTTPS invoice URL. LOGIN_KEY is a random 32-byte base64 key used to encrypt Replicate session state. The public app never receives these secrets or the private namespace. Recording is off. Limit dashboard access to trusted operators.

To start a new sign-in window, use an authenticated operator CLI.

```sh
npx wrangler kv key put start login --ttl 1500 --remote --binding VESUNA_INVOICE_PRIVATE -c wrangler.invoice.jsonc
```

At the next five-minute trigger, open Browser Run → Live Sessions in the Cloudflare dashboard and complete sign-in in Live View within nine minutes. If the account opens a different landing page, navigate to the pinned December invoice. The Worker validates the export before saving only Replicate-domain cookies, encrypted for up to seven days between successful runs. It never copies an existing desktop session. A successful login triggers a second check in a fresh browser. The Mac fallback stays paused.

Every hour the Worker reads the billing page, checks invoice links against the configured account and downloads new or unfinished monthly usage exports. It validates the ID, period, line totals and adjustments before archiving. It processes up to six files per run, starting with unseen periods and the least recently checked drafts. Final invoices are skipped on later runs. Keep LOGIN_KEY stable. Private KV stores encrypted JSON under monthly keys for 35 days after the last draft and 365 days after finalization. Invoice IDs and period metadata remain private. The Worker refreshes its encrypted copy of the cookies issued by Replicate. Only Replicate can extend the underlying login.

Check lastAutomatic, summary and status in private KV. If login-required appears, start a new sign-in using the command above. To retry a failed export immediately at the next five-minute trigger, replace `start login` with `retry once`. A failed check leaves the last validated public rate in place.

## Email monitoring

Deploy wrangler.monitor.jsonc separately. Set ALERT_TO as a Worker secret with the verified operator address. The monitor can read the shared cost snapshot and invoice health. It cannot read the private session or invoices. Every five minutes it checks for sync failures, missing usage costs, stale invoice checks (80 minutes), stale usage (30 minutes), and a known session expiry within 48 hours. A 40-day gap without a new billing period prompts a review even if the account had no activity.

The monitor sends a message when the issue changes, once per day while it persists and once on recovery. A failed send is retried on the next check. Inspect sync-notice and mail-error in shared KV. For a single delivery test on a healthy deployment run the following command.

```sh
npx wrangler kv key put monitor-test once --ttl 1800 --remote --binding VESUNA_COSTS -c wrangler.monitor.jsonc
```

Both checks and email depend on Cloudflare. A platform-wide outage can delay notification.

## Replicate invoice PDFs

Cloudflare Email Routing delivers the dedicated billing mailbox to vesuna-invoice-mail. Configure Gmail to forward only new mail from invoice+statements@replicate.com with the subject phrase "New invoice from Replicate" and an attachment. Keep global forwarding disabled. The original remains in Gmail. The Worker forwards authenticated Google forwarding confirmations to the verified owner.

Deploy with wrangler.mail.jsonc. OWNER is the verified original recipient and ARCHIVE_KEY is a separate random 32-byte base64 secret. Preserve it across deployments. The first Authentication-Results field must come from the receiving Cloudflare MX and report DMARC pass. The Worker checks sender, recipient, subject and PDF format. It never opens invoice links. Duplicate PDFs share a content hash. Private KV retains the encrypted files for 365 days. Values contain a 12-byte nonce, 16-byte GCM tag and AES-256-GCM ciphertext, with the full KV key as associated data.

Credit purchases use the credit prefix. Other PDFs use invoice. Neither changes public usage rates. Check last-mail for the latest new PDF processed through routing. Processing errors on authenticated invoice messages trigger an owner email at most once per day. A missing forward cannot be detected from this mailbox alone. To investigate, compare Gmail originals with the archive and Email Routing activity.

## Private model costs

Bind VESUNA_MODEL_USAGE to the same private KV namespace on the cost and invoice Workers. Keep this binding off the public site. The cost Worker uses REPLICATE_READ to list successful predictions every 15 minutes. It retains counts and identifiers for 45 days and checks public price cards every six hours. It stores no prompts, files or output URLs in this namespace.

Run `node scripts/model-report.ts` with Cloudflare access to read the current calendar month. Use `node scripts/model-report.ts estimates:2026-12` for a specific UTC month. Old predictions may lack output counts. Unsupported units, missing counts and ambiguous price tiers stay unpriced. Estimates apply current rates only to covered runs. A price change can revalue prior runs.

For provider totals use `node scripts/model-report.ts invoice:2026-12-02:draft`, replacing the start date and state with the billing period and draft or final. This separate export still needs a valid Replicate billing session. Totals exclude credits and adjustments. Keep these reports private. Public statements show only the approved job outputs, current rate and any applicable invoice rate. Draft rates expire after two hours.

### Interpreting coverage

The collector reads numeric billing metrics, including character counts, output duration, input and output megapixels, and token counts. It matches resolution and model variant before applying a tier. Hardware estimates use prediction time rounded up to whole seconds only when the same public model lists a per-second rate. Output duration and prediction time are distinct. Actual invoice periods, rounding and credits can change the amount due.

The private report separates single estimates from ranges and missing data. A range requires a calculable amount for every listed tier. Missing token or image counts never default to one or zero. An archived FLUX Schnell output count can be restored from the private `archived-flux:YYYY-MM` map keyed by exact prediction ID. Only import counts verified against successful provider records. Keep all prediction IDs and reports out of the public repository.

## Replicate completion webhooks

The private team runner uses `npm run paid:team` with REPLICATE_API_TOKEN in the environment. This spends money on one image after a successful reservation. It skips public publication. Use `npm run paid:team -- /private/path/to/new-workspace.json` to keep the workspace tokens in a new file outside the repository. The original standalone paid-run command still supports independent accounts and does not send their outputs to Vesuna.

For other clients on the configured Replicate account, add these fields to each new prediction request.

```json
{
  "webhook": "https://hooks.vesuna.app/replicate",
  "webhook_events_filter": ["completed"]
}
```

Replicate supplies a signing secret per account via GET /v1/webhooks/default/secret. Use the same account as REPLICATE_READ. Configure REPLICATE_SIGNING_KEY as a Worker secret with wrangler.capture.jsonc. Never put the signing secret in a prediction request or the API token in the webhook URL. The receiver checks the raw body, signature and timestamp within five minutes. It rejects bodies above 8 MiB. Failed, canceled and unfinished predictions do not produce success entries.

The receiver stores the prediction ID, timing, model, measured quantities and estimate in private KV for 45 days. It discards prompts, generated content and logs. Use `node scripts/model-report.ts capture:YYYY-MM:PREDICTION_ID` with the UTC creation month and Cloudflare access to inspect a receipt. A missing rate leaves the price pending. KV replication can delay visibility. Scheduled reconciliation joins the receipts with the prediction list by prediction ID, rechecks rates and updates the monthly report. Requests without the callback still use polling. Public statements remain limited to approved examples. A receipt does not authorize a charge, settle a reservation or publish a job.

### Checking webhook coverage

In the private monthly report, compare successful webhook predictions with the subset priced after reconciliation. Neither number measures delivery failures. Missing prices stay out of the estimated total. Check the corresponding receipt for absent counters, then inspect the model's current pricing.

Speech can use the provider character count or the ElevenLabs v3 text prompt length. Video uses measured output seconds at the reported resolution. Language models require both token counts when both are billable. A completion time alone cannot establish those counts.

The invoice report also shows the change since the preceding draft export for the same period. This comparison is independent of webhooks and can include delayed charges, corrections or multiple runs. Never add it to the estimated total or treat it as a receipt for a single prediction.

### Grok and Luna reconciliation

Run `node scripts/model-report.ts reconciliation` with private Cloudflare access. The invoice Worker archives validated metered lines per billing period. The cost Worker compares adjacent exports against signed webhook receipts and the paginated prediction list. The two exports must cover the same invoice within six hours. A candidate must be the only matching prediction in the interval. A video must have matching resolution and billed whole seconds consistent with the measured duration rounded up. This is a check on the invoice line, not a general rounding rule. Luna needs separate positive input and output token deltas at consistent rates.

Draft and final refer to the invoice state. Both are model-level attributions before credits. Neither is a request receipt. A change to a matched meter sends the attribution to review. Additional seconds at another Grok resolution can accrue independently. A decrease, missing meter or changed rate still requires review. A missing baseline, delayed line or multiple candidates cannot authorize a settlement. The report preserves the original webhook estimate. Use the attributed value in its place for review and never add both. Only the team can access these records. Neither Worker changes ledger history or publishes requests. The API check uses the Replicate token and archived meter readings. It does not open a billing browser. The report records the prediction check and billing evidence times separately. Interval caches keep IDs, model names, status, timestamps and selected numeric or categorical usage metrics for one hour. The Worker checks available prediction metrics against the signed capture and meter changes. If Luna omits token counts, the report identifies the invoice delta as the only source of billed units. A draft older than two hours enters the awaiting-invoice state. Rechecking predictions cannot renew a draft or establish the final charge.

### Optional final usage attachment

The mailbox can process an attached Replicate monthly usage JSON if the provider supplies one for an identified billing period. Ordinary prepaid purchase PDFs do not supply model usage. The observed mailbox contains credit purchases only. Keep the scheduled billing export and its session alerts enabled while no provider feed supplies fresh readings.

The mail Worker requires the configured recipient, invoice sender, matching subject, DMARC and aligned Replicate DKIM from Cloudflare. It checks the invoice ID against the known billing period, validates totals and unit arithmetic, and accepts only paid or finalized exports. December 2026 also requires the pinned invoice hash and valid FLUX line. Only that public rate can update the shared site data. A matching final can corroborate an existing isolated interval. A monthly total alone cannot establish a per-request cost. A new period needs a trusted baseline.
