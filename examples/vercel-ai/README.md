# Delivery quotes with Vercel AI SDK

Compare standard and express delivery for a parcel. The [tool](index.ts) uses `vesuna-vercel-ai` and the framework's `execute` interface. All inputs are synthetic. The quoted tool cost is simulated and independent of any price in the output.

## Run locally

Use Node.js 24+ and npm. If you already cloned the repository, start at `npm ci` in its root.

```sh
git clone --depth 1 https://github.com/vesuna/vesuna.git
cd vesuna
npm ci
npm run example:vercel-ai
```

```text
first-step settled Delivery $8.00
first-step replayed callback skipped
second-step blocked callback skipped
Verified against the statement. Callback count: 1
```

Each step needs 600 microdollars. Only 400 of the 1,000 remain after the first call. Try a fresh job with a 1,200 limit.

```sh
npm run example:vercel-ai -- --raise
```

The second step now returns `Delivery $16.00`. The duplicate still skips the callback. The [runner](../run.ts) checks the dispatch counts against the job statement and exits with an error if they differ.

## Try a hosted job

Set `VESUNA_TOKEN` to a [workspace operator token](https://vesuna.app/dashboard) in your server environment. Run `npm run example:vercel-ai -- --hosted`. This writes a job to Vesuna with simulated charges. Keep your token private. [Learn how example activity is counted](../README.md#hosted-mode).

## Adapt it

Replace the callback in `index.ts` with your service. Replace the fixed receipt in `run.ts` with the actual provider request ID and cost. Choose a maximum that covers the call, use a new step ID for each new input and preserve it on retry. For your own workload, replace the example client reference and the demo assertions. Model planning outside the tool needs its own budget check.

[Integration guide](https://vesuna.app/docs?sdk=vercel-ai#frameworks) · [Report a problem](https://github.com/vesuna/vesuna/issues/new?template=sdk-example.md) · [MIT license](../../LICENSE)
