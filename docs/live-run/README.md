# One live request through Vesuna
A local Vesuna ledger reserved $0.003 for one FLUX.1 schnell image on Replicate. The one-off adapter ran the request and polled Replicate for its final state. The model produced one image. The ledger settled $0.003 using the published unit rate. Invoice reconciliation is pending.

The statement records two operations on the same job. The first has one dispatch and the prediction ID recorded in provider.json. The next request exceeded the remaining budget and has zero dispatch attempts. The public sandbox uses simulated providers.

[Ledger statement](statement.json) · [Provider response fields](provider.json) · [Generated image](cover.webp) · [Run source](run.mjs) · [Model pricing](https://replicate.com/black-forest-labs/flux-schnell)

The account holder can query the prediction URL in provider.json using a Replicate API token. The image is archived here because the provider may expire its output URL. To avoid a duplicate purchase, inspect the saved records rather than rerunning the script.
