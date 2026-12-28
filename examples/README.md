# Run a tool under a task budget

Each project calls its framework's native tool API. The default run uses the Vesuna ledger in memory and a deterministic callback. No account, provider key or model call is required. The examples share the repository lockfile and [runner](run.ts).

With Node.js 24 or newer, run these commands once.

```sh
git clone --depth 1 https://github.com/vesuna/vesuna.git
cd vesuna
npm ci
```

| Project | Run from the repo root | Callback |
| --- | --- | --- |
| [LangChain](langchain/) | `npm run example:langchain` | Invoice status |
| [OpenAI Agents SDK](openai-agents/) | `npm run example:openai-agents` | Support triage |
| [Vercel AI SDK](vercel-ai/) | `npm run example:vercel-ai` | Delivery quotes |

Each run checks one settlement, a replay and an over-budget block. Append `-- --raise` to any command for a fresh job with enough budget for the second step. The retry still sends nothing. The tool wrapper only covers the callback.

## Hosted mode

Set `VESUNA_TOKEN` to a workspace operator token and append `-- --hosted` to one command. Only hosted mode writes to Vesuna. It sends synthetic job data and reports a simulated charge. It never calls a paid model. The operator token stays on the server.

The example uses `clientRef: vesuna-sdk-example`. Tagged jobs appear under [Quickstarts](https://vesuna.app/proof#sdk-usage) unless the workspace is marked as team or automated. Local runs never contribute. Set `reportSdk: false` in the runner budget to omit the SDK header.

[Report an integration issue](https://github.com/vesuna/vesuna/issues/new?template=sdk-example.md) · [MIT license](../LICENSE)
