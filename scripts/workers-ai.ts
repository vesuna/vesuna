import { pathToFileURL } from 'node:url';
import { budgetedSample } from './budgeted-sample.ts';

const model = '@cf/google/gemma-4-26b-a4b-it';
export async function runInference(token: string, account: string, key: string, send = fetch, log = console.log) {
  if (!/^[0-9a-f]{32}$/i.test(account) || !key?.trim()) throw Error('Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN.');
  return budgetedSample(
    token,
    { provider: 'cloudflare', model: model.slice(1), maximum: '1000', label: 'Gemma 4 at list price' },
    async () => {
      return classifyTicket(account, key, 'My invoice is missing.', send);
    },
    send,
    log,
  );
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] !== '--live') console.log('Run node scripts/workers-ai.ts --live for one metered request. Each invocation creates a new job.');
  else console.log(await runInference(process.env.VESUNA_TOKEN ?? '', process.env.CLOUDFLARE_ACCOUNT_ID ?? '', process.env.CLOUDFLARE_API_TOKEN ?? ''));
}

export async function classifyTicket(account: string, key: string, ticket: string, send = fetch) {
  if (!/^[0-9a-f]{32}$/i.test(account) || !key?.trim() || !/^[ -~]{1,160}$/.test(ticket)) throw Error('Invalid account, key or ticket.');
  const res = await send('https://api.cloudflare.com/client/v4/accounts/' + account + '/ai/run/' + model, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(45000),
    body: JSON.stringify({
      messages: [{ role: 'user', content: 'Classify this ticket as Billing or Technical. Reply with one word. ' + ticket }],
      max_tokens: 512,
      temperature: 0,
    }),
  });
  if (!res.ok) throw Error('Workers AI returned HTTP ' + res.status + '. Review the hold.');
  const { result, success } = await res.json();
  const input = result?.usage?.prompt_tokens,
    output = result?.usage?.completion_tokens;
  const providerRequestId = res.headers.get('cf-ray');
  if (!success || !providerRequestId || !Number.isSafeInteger(input) || input < 1 || !Number.isSafeInteger(output) || output < 0)
    throw Error('Missing Cloudflare usage or Ray ID. Review the hold.');
  const chargedMicros = String((BigInt(input) + 3n * BigInt(output) + 9n) / 10n);
  return {
    providerRequestId,
    chargedMicros,
    output: {
      inputTokens: input,
      outputTokens: output,
      answer: result.choices?.[0]?.message?.content?.trim() || result.response || null,
      finish: result.choices?.[0]?.finish_reason,
    },
  };
}
