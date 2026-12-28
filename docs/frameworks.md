# Budget a tool call with Vesuna

## Start without a key

Run [one of three open-source projects](../examples/README.md) locally using the published 0.1.1 packages. Compare limits of 1,000 and 1,200 microdollars before connecting your backend.

## Install an adapter

[Run your first budget check](https://vesuna.app/docs#frameworks) in Node with a workspace operator token and a simulated callback. The job uses the reference `vesuna-sdk-example` so its activity appears separately in [Proof](https://vesuna.app/proof#sdk-usage). Expect one settlement, a replay and one block.

Version 0.1.1 adds the package name and version in the `X-Vesuna-SDK` header on reservations. Set `reportSdk: false` in the budget to opt out. No install hook or tracking request is required. The public [usage endpoint](https://vesuna.app/api/usage) counts distinct workspaces and decisions over 30 days. A workspace can appear under several SDKs. Package tags are self-reported. Untagged requests still enforce the budget.

Choose the npm package for your framework. Each command installs the adapter, its SDK peer and Zod in a Node.js 24+ ESM app.

### LangChain

```sh
npm install vesuna-langchain
```

### OpenAI Agents SDK

```sh
npm install vesuna-openai-agents
```

### Vercel AI SDK

```sh
npm install vesuna-vercel-ai
```

Use [the interactive guide](https://vesuna.app/docs#frameworks) for a custom tool with your own input schema. The package exports `createTool`, `withBudget` and a ticket classifier factory. We tested the npm packages at version 0.1.0 in three clean projects with a local ledger and a simulated provider. The linked live statements below record earlier source integrations.

## Run the optional repository examples

Run the examples from a checkout with Node.js 24 or later. Each SDK invokes a ticket classifier twice. An in-memory Vesuna server checks the limits and a simulated provider supplies the response. No API key is required.

```sh
git clone https://github.com/vesuna/vesuna.git
cd vesuna
npm ci
npm run frameworks
```

| SDK | Run just this tool | Team run with Workers AI |
| --- | --- | --- |
| [LangChain](https://docs.langchain.com/oss/javascript/langchain/tools) | `npm run frameworks -- langchain` | [Statement](https://vesuna.app/proof?run=e283641f45ba45d996a14474f4266154#workspace-records) |
| [OpenAI Agents SDK](https://openai.github.io/openai-agents-js/guides/tools/) | `npm run frameworks -- openai` | [Statement](https://vesuna.app/proof?run=d91f3e05e86c4280b59a9094263377b1#workspace-records) |
| [Vercel AI SDK](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling) | `npm run frameworks -- vercel` | [Statement](https://vesuna.app/proof?run=61b87794ea4e47b68389991192a92062#workspace-records) |

Look for `settled`, then `blocked` with `reason: 'over_limit'` and `calls: 1`. The local job starts with 1,000 microdollars. The first reservation uses the full limit and settlement returns 950. The next call needs another 1,000, so the callback never runs a second time.

## Run a live tool

[Configure the operator token and Cloudflare credentials](provider-starters.md). Append `--live` to one command, for example `npm run frameworks -- openai --live`. Each invocation opens a new hosted job and can incur one Workers AI charge. Only the fixed sample ticket goes to the model. The app reports token usage at list price, rounded up to microdollars. Check your provider plan for actual billing.

The examples invoke the SDK tool directly. They do not run a planning model. The OpenAI Agents SDK example uses the SDK's function tool with Workers AI as its backend. No OpenAI API key is needed.

## Register a tool in your agent

The [tool factories](../scripts/frameworks/tools.ts) accept a server-side budget and a callback that returns a provider receipt. When using the package, replace the local tools import with the named factory from your package, such as `import { langchain } from "vesuna-langchain"`. The Workers AI callback below comes from the example repository. Use the tool for one logical step. Supply the same request ID when retrying that step and create a new tool with a different ID for the next step. Keep the job ID stable across steps that share a budget.

```ts
import { langchain, openai, vercel } from './scripts/frameworks/tools.ts';
import { classifyTicket } from './scripts/workers-ai.ts';

const budget = {
  token: process.env.VESUNA_TOKEN!,
  jobId: process.env.VESUNA_JOB_ID!,
  requestId: process.env.VESUNA_REQUEST_ID!,
  provider: 'cloudflare',
  tool: 'classify_ticket',
  label: 'Support ticket',
  maxMicros: '1000',
};

async function classify(ticket: string) {
  const receipt = await classifyTicket(
    process.env.CLOUDFLARE_ACCOUNT_ID!,
    process.env.CLOUDFLARE_API_TOKEN!,
    ticket,
  );
  return { ...receipt, output: receipt.output.answer ?? 'No answer returned' };
}

const langChainTools = [langchain(budget, classify)];
const agentTools = [openai(budget, classify)];
const vercelTools = { classify_ticket: vercel(budget, classify) };
```

Pick the matching collection for your framework's `tools` setting. [Create a caller-reported job](https://vesuna.app/docs#workspace-api) with Cloudflare allowed and supply an 8–128 character request ID using letters, numbers, hyphens or underscores. Keep tokens and limits out of model arguments. The sample accepts up to 160 printable ASCII characters. Review your price ceiling before changing the prompt or model.

The wrapper only covers the registered callback. Budget planning calls and any other paid tools separately. For another tool, adapt its schema and use [withBudget](../scripts/frameworks/budget.ts) around the paid operation. Disable provider retries or give each paid attempt a separate reservation.

- **Settled** returns the tool output and the reported charge.
- **Blocked** skips the provider. Stop or ask the owner to raise the limit.
- **Replayed** skips the provider. Read the previous result from your own storage or inspect the statement.
- **Unknown outcome** leaves the reservation for review. Check the provider record and [resolve the existing operation](https://vesuna.app/docs#recovery) before retrying.
