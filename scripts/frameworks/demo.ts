import { pathToFileURL } from 'node:url';
import { RunContext } from '@openai/agents';
import { classifyTicket } from '../workers-ai.ts';
import { type Budget, type Receipt, request } from './budget.ts';
import { langchain, openai, vercel } from './tools.ts';

export const names = ['langchain', 'openai', 'vercel'] as const;
type Framework = (typeof names)[number];
export async function runExample(
  framework: Framework,
  origin: string,
  token: string,
  classify: (ticket: string) => Promise<Receipt<string>>,
  log = console.log,
) {
  const provider = origin === 'https://vesuna.app' ? 'cloudflare' : 'local';
  const { data: job } = await request(origin, token, '', {
    policyId: 'caller-reported',
    providers: provider,
    clientRef: framework + '-starter',
    limitMicros: '1000',
  });
  log(framework, job.jobId);
  let calls = 0;
  const counted = (ticket: string) => {
    calls++;
    return classify(ticket);
  };
  async function invoke(step: string) {
    const input = { ticket: 'My invoice is missing.' };
    const budget: Budget = {
      origin,
      token,
      jobId: job.jobId,
      provider,
      requestId: framework + '-' + step,
      label: framework + ' ticket at list price',
      tool: 'classify_ticket',
      maxMicros: '1000',
    };
    if (framework === 'langchain') return langchain(budget, counted).invoke(input);
    if (framework === 'openai') return openai(budget, counted).invoke(new RunContext(), JSON.stringify(input));
    return vercel(budget, counted).execute!(input, { toolCallId: budget.requestId, messages: [], context: {} });
  }
  const first = await invoke('first');
  const second = await invoke('second');
  const { data } = await request(origin, token, '/' + job.jobId + '/statement');
  const [a, b] = data.operations;
  if (
    calls !== 1 ||
    data.operations.length !== 2 ||
    a.state !== 'settled' ||
    a.dispatches !== 1 ||
    b.state !== 'denied' ||
    b.reason !== 'over_limit' ||
    b.dispatches !== 0 ||
    data.totals.heldMicros !== '0'
  )
    throw Error('Statement did not match expected decisions.');
  return { framework, jobId: job.jobId, first, second, calls };
}

async function demo() {
  const args = process.argv.slice(2);
  const selected = names.filter((n) => args.includes(n));
  const live = args.includes('--live');
  if (args.some((a) => a !== '--live' && !selected.some((n) => n === a)) || (live && selected.length !== 1))
    throw Error('Choose one of langchain, openai or vercel for --live.');
  if (live) {
    const { VESUNA_TOKEN, CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN } = process.env;
    if (!VESUNA_TOKEN || !CLOUDFLARE_ACCOUNT_ID || !/^[0-9a-f]{32}$/i.test(CLOUDFLARE_ACCOUNT_ID) || !CLOUDFLARE_API_TOKEN?.trim())
      throw Error('Set VESUNA_TOKEN, CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN.');
    console.log(
      await runExample(selected[0]!, 'https://vesuna.app', VESUNA_TOKEN, async (ticket) => {
        const receipt = await classifyTicket(CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN, ticket);
        return { ...receipt, output: receipt.output.answer ?? 'No answer returned' };
      }),
    );
    return;
  }
  const { openDb } = await import('../../tests/helpers.ts');
  const { startApp } = await import('../../tests/http-helpers.ts');
  const db = openDb();
  const app = await startApp(db, { selfServe: true });
  try {
    const { tokens } = await (
      await fetch(app.url + '/v1/workspaces', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Local framework example' }),
      })
    ).json();
    console.log('Local Vesuna ledger. Simulated provider. No paid calls.');
    for (const framework of selected.length ? selected : names) {
      console.log(
        await runExample(framework, app.url, tokens.operator, async () => ({ providerRequestId: crypto.randomUUID(), chargedMicros: '50', output: 'Billing' })),
      );
    }
  } finally {
    await app.close();
    await db.end();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await demo();
