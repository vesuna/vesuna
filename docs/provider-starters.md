# Run a live budget check from Node.js

Use Node.js 24 or later. Each invocation with `--live` opens a fresh job in your existing workspace and can incur one provider charge. For a free test, [use the simulated API](https://vesuna.app/developers#runner).

1. [Open a workspace](https://vesuna.app/dashboard). Save the operator token as `VESUNA_TOKEN` in your server environment. Keep the owner token separate.
2. Set `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` using [Cloudflare’s Workers AI setup guide](https://developers.cloudflare.com/workers-ai/get-started/rest-api/). Scope the token to the account you intend to use.
3. Run these commands. No package installation is required.

```sh
git clone https://github.com/vesuna/vesuna.git
cd vesuna
node scripts/workers-ai.ts --live
```

The fixed prompt asks Gemma 4 to classify a missing invoice. Your backend reserves the full $0.001 task budget and calls the model only on a fresh grant. A replay cannot authorize another dispatch. The response supplies token counts. The script reports the list-price value to Vesuna and requests the original maximum again. Look for `second: 'blocked'`. Find the printed job ID in the workspace to see both decisions. Only the workspace owner can publish that statement.

[Team statement](https://vesuna.app/proof?run=cd6dc60601ae4a4bb14d09bef7d167c0#workspace-records) · [Source](../scripts/workers-ai.ts)

The team run used 35 input and 155 output tokens. At [Cloudflare list prices](https://developers.cloudflare.com/workers-ai/platform/pricing/) of $0.10 and $0.30 per million tokens, this comes to $0.000050 before any free allowance. The remaining $0.000950 could not cover another $0.001 reservation. The script rounds up to whole microdollars and uses the Cloudflare Ray ID for tracing. An empty or truncated answer can still consume tokens.

## Optional ElevenLabs voice test

This adapter passed local tests. The team account had insufficient quota for a live clip. With a funded account and `ELEVENLABS_API_KEY` in the server environment, run `node scripts/voice.ts --live`. The script sends 19 characters to [Multilingual v2](https://elevenlabs.io/docs/api-reference/text-to-speech/convert) and saves a local MP3. At [$0.08 per thousand characters](https://elevenlabs.io/pricing/api), the sample reserves and reports $0.001520. Plan prices and credits vary.

## Recovery

Review your provider rate before running either example. The samples use fixed inputs and list prices. For a different task, calculate a conservative ceiling for the specific request and use the [reservation and settlement API](api.md). Provider credentials stay on your backend.

If a run fails after reservation, keep the printed job and operation IDs. Check provider history before trying again. If charged, settle the existing operation with the amount and request ID. Release only a confirmed no-charge operation. An uncertain outcome should remain on hold for [owner review](https://vesuna.app/docs#recovery). Running the script again creates a new job.
