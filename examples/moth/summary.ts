import { createTool } from 'vesuna-langchain';
import { z } from 'zod';

const model = 'claude-sonnet-4.6';
const base = 'https://api.runmoth.ai/v1';
const inputBound = 1000n;

function rate(value: string) {
  if (typeof value !== 'string' || !/^\d{1,8}(\.\d{1,6})?$/.test(value)) throw Error('Invalid Moth rate');
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole! + fraction.padEnd(6, '0'));
}

export async function estimate(cap: number, http = fetch) {
  if (!Number.isInteger(cap) || cap < 1 || cap > 500) throw Error('Invalid output cap');
  const response = await http(base + '/models', { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw Error('Moth catalog unavailable');
  const catalog = await response.json();
  const matches = catalog.data.filter((m: { id: string }) => m.id === model);
  if (catalog.stale || matches.length !== 1 || matches[0].status !== 'available') throw Error('Check current model availability');
  const { input_usd_per_mtok, output_usd_per_mtok } = matches[0].pricing;
  const price = rate(input_usd_per_mtok) * inputBound + rate(output_usd_per_mtok) * BigInt(cap);
  return String((price + 999999n) / 1000000n);
}

type Job = { origin?: string; token: string; jobId: string; requestId: string };
export async function summarize(job: Job, key: string, cap: number, http = fetch) {
  if (!key.trim()) throw Error('Missing Moth key');
  const maxMicros = await estimate(cap, http);
  const tool = createTool({
    budget: { ...job, provider: 'moth', tool: 'market_summary', label: 'Moth summary', maxMicros },
    description: 'Summarize the sample market-hours record in one sentence.',
    schema: z.object({}).strict(),
    async execute() {
      const response = await http(base + '/chat/completions', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
        headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
        body: JSON.stringify({ model, stream: false, max_tokens: cap,
          messages: [{ role: 'user', content: 'Summarize this example in one sentence. The market is closed and reopens Monday at 09:30 ET.' }] }),
      });
      const chargedMicros = response.headers.get('moth-charged-micros');
      if (!response.ok || !chargedMicros || !/^(0|[1-9]\d{0,17})$/.test(chargedMicros) || BigInt(chargedMicros) > BigInt(maxMicros))
        throw Error('Reconcile the Moth receipt before retrying');
      const body = await response.json();
      if (typeof body.id !== 'string' || !body.id) throw Error('Missing completion ID');
      return { chargedMicros, providerRequestId: body.id, output: body.choices?.[0]?.message?.content ?? null };
    },
  });
  return tool.invoke({});
}

if (import.meta.main) {
  const env = process.env;
  if (process.argv[2] === '--live') {
    if (!env.VESUNA_OPERATOR_TOKEN || !env.VESUNA_JOB_ID || !env.VESUNA_REQUEST_ID || !env.MOTH_API_KEY) throw Error('Missing server environment variables');
    console.log(await summarize({ token: env.VESUNA_OPERATOR_TOKEN, jobId: env.VESUNA_JOB_ID, requestId: env.VESUNA_REQUEST_ID }, env.MOTH_API_KEY, 50));
  } else {
    for (const cap of [500, 50]) console.log(cap, 'output tokens, estimated hold in microdollars', await estimate(cap));
  }
}
