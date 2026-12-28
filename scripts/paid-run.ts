// One paid request to a real provider, budgeted by a running Vesuna server with optional private capture.
//   REPLICATE_API_TOKEN=... node scripts/paid-run.ts https://example.com [file for the workspace tokens]
// This spends real money: one Replicate prediction at the model's published unit price. It runs once and never retries.
// Team capture sends the completed prediction to Vesuna and skips publication.
import { writeFileSync } from 'node:fs';

const MODEL = 'black-forest-labs/flux-schnell';
// Published price of one image, in microdollars. It is the amount reported, and it has not been checked against an invoice.
const UNIT_PRICE_MICROS = 3000;
const LIMIT_MICROS = 5000;

const teamCapture = process.argv.includes('--team-capture');
const args = process.argv.slice(2).filter((arg) => arg !== '--team-capture');
const given = args[0] ?? '';
const base = given.endsWith('/') ? given.slice(0, -1) : given;
const tokenFile = args[1];
if (teamCapture && base !== 'https://vesuna.app') throw Error('Team capture requires the production workspace.');
const providerToken = process.env.REPLICATE_API_TOKEN;
if (!base.startsWith('http://') && !base.startsWith('https://')) {
  console.error('Usage: REPLICATE_API_TOKEN=... node scripts/paid-run.ts <address of a running server> [file for the workspace tokens]');
  process.exit(2);
}
if (!providerToken) {
  console.error('REPLICATE_API_TOKEN is not set. Nothing was sent.');
  process.exit(2);
}

// biome-ignore lint/suspicious/noExplicitAny: this script reads arbitrary response fields.
type Body = any;
async function vesuna(method: string, path: string, token: string | null, body?: unknown, key?: string): Promise<Body> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  if (key) headers['idempotency-key'] = key;
  const response = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const parsed = (await response.json()) as Body;
  if (!response.ok) throw new Error(`${method} ${path} answered ${response.status}: ${JSON.stringify(parsed?.error ?? parsed)}`);
  return parsed;
}

const workspace = await vesuna('POST', '/v1/workspaces', null, { name: 'Vesuna team: paid run' });
const { owner, operator } = workspace.tokens;
if (tokenFile) writeFileSync(tokenFile, JSON.stringify({ workspaceId: workspace.workspaceId, owner, operator }), { mode: 0o600 });

const job = await vesuna('POST', '/v1/jobs', operator, {
  policyId: 'caller-reported',
  clientRef: 'paid-run',
  limitMicros: String(LIMIT_MICROS),
  providers: 'replicate',
});

// Ask first. The provider is called only after the answer is "allowed".
const first = await vesuna(
  'POST',
  `/v1/jobs/${job.jobId}/reservations`,
  operator,
  { label: 'One cover image', provider: 'replicate', maxMicros: String(UNIT_PRICE_MICROS) },
  `paid-run-${crypto.randomUUID()}`,
);
if (first.decision !== 'allowed') throw new Error(`The first request was not allowed: ${first.reason}`);

const response = await fetch(`https://api.replicate.com/v1/models/${MODEL}/predictions`, {
  method: 'POST',
  headers: { authorization: `Bearer ${providerToken}`, 'content-type': 'application/json', prefer: 'wait' },
  body: JSON.stringify({
    ...(teamCapture ? { webhook: 'https://hooks.vesuna.app/replicate', webhook_events_filter: ['completed'] } : {}),
    input: { prompt: 'A plain paper report cover with a small orange triangle, studio light', num_outputs: 1 },
  }),
});
const prediction = (await response.json()) as Body;

let settled: Body;
if (response.ok && prediction.status === 'succeeded') {
  settled = await vesuna('POST', `/v1/jobs/${job.jobId}/operations/${first.operationId}/settlement`, operator, {
    chargedMicros: String(UNIT_PRICE_MICROS),
    providerRequestId: prediction.id,
  });
} else {
  // Not succeeded within the wait: nothing is reported as charged, and the hold stays for a person to resolve.
  console.log(
    JSON.stringify(
      {
        outcome: 'provider_did_not_succeed',
        httpStatus: response.status,
        predictionId: prediction?.id ?? null,
        predictionStatus: prediction?.status ?? null,
        jobId: job.jobId,
      },
      null,
      2,
    ),
  );
  process.exit(1);
}

// A second image would cost the same again, which no longer fits. It is asked for and never sent.
const second = await vesuna(
  'POST',
  `/v1/jobs/${job.jobId}/reservations`,
  operator,
  { label: 'A second cover image', provider: 'replicate', maxMicros: String(UNIT_PRICE_MICROS) },
  `paid-run-${crypto.randomUUID()}`,
);

const publication = teamCapture ? null : await vesuna('POST', `/v1/jobs/${job.jobId}/publication`, owner, {});

console.log(
  JSON.stringify(
    {
      server: base,
      model: MODEL,
      predictionId: prediction.id,
      predictionStatus: prediction.status,
      predictionCreatedAt: prediction.created_at,
      predictionCompletedAt: prediction.completed_at ?? null,
      predictTimeSeconds: prediction.metrics?.predict_time ?? null,
      reportedChargeMicros: String(UNIT_PRICE_MICROS),
      firstDecision: first.decision,
      jobStatusAfterSettlement: settled.jobStatus ?? null,
      secondDecision: second.decision,
      secondReason: second.reason ?? null,
      secondRequestSentToProvider: false,
      statement: publication ? base + publication.url : null,
      teamCapture,
      jobId: job.jobId,
    },
    null,
    2,
  ),
);
