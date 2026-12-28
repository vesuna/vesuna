export class QuotaRefusal extends Error {}

export async function budgetedSample<T>(
  token: string,
  options: { provider: string; model: string; maximum: string; label: string },
  invoke: () => Promise<{ providerRequestId: string; chargedMicros: string; output: T }>,
  send = fetch,
  log = console.log,
) {
  const { provider, model, maximum, label } = options;
  const origin = 'https://vesuna.app';
  if (!token?.trim()) throw Error('Missing operator token');
  async function post(path: string, body: object, id?: string) {
    const response = await send(origin + '/v1/jobs' + path, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', ...(id ? { 'idempotency-key': id } : {}) },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw Error('Vesuna returned HTTP ' + response.status + ' for ' + path);
    return { status: response.status, data: await response.json() };
  }
  const job = (await post('', { policyId: 'caller-reported', providers: provider, clientRef: provider + '-starter', limitMicros: maximum })).data;
  if (!/^[a-zA-Z0-9_-]{6,100}$/.test(job?.jobId ?? '')) throw Error('Invalid job response');
  const path = '/' + job.jobId;
  log('Job', job.jobId);
  const reserve = (id: string) => post(path + '/reservations', { label, provider, tool: model, maxMicros: maximum }, id);
  const first = await reserve('sample-first');
  const op = first.data;
  if (
    first.status !== 201 ||
    op.replayed !== false ||
    op.decision !== 'allowed' ||
    op.state !== 'dispatching' ||
    op.heldMicros !== maximum ||
    op.destination?.provider !== provider ||
    !/^[a-zA-Z0-9_-]{6,100}$/.test(op.operationId ?? '')
  )
    throw Error('No fresh reservation. No provider call sent.');
  log('Reservation', op.operationId);
  const { providerRequestId, chargedMicros, output } = await invoke().catch(async (error: unknown) => {
    if (error instanceof QuotaRefusal) {
      const release = await post(path + '/operations/' + op.operationId + '/release', {});
      if (release.data.state !== 'released') throw Error('Review the reservation. Release was not confirmed.');
      throw Error('ElevenLabs rejected the request for insufficient quota. The hold was released.');
    }
    throw error;
  });
  if (!/^[1-9][0-9]*$/.test(chargedMicros) || !/^[A-Za-z0-9._:-]{1,128}$/.test(providerRequestId)) throw Error('Invalid provider record. Review the hold.');
  log('Provider request', providerRequestId, 'List price in USD micros', chargedMicros);
  const settlement = await post(path + '/operations/' + op.operationId + '/settlement', { chargedMicros, providerRequestId });
  if (settlement.data.state !== 'settled' || settlement.data.confirmedMicros !== chargedMicros || settlement.data.overcharged)
    throw Error('Review settlement before continuing.');
  const second = (await reserve('sample-second')).data;
  if (second.decision !== 'blocked' || second.reason !== 'over_limit' || second.state !== 'denied')
    throw Error('Unexpected second decision. No second provider call sent.');
  return { jobId: job.jobId, operationId: op.operationId, providerRequestId, reportedMicros: chargedMicros, second: second.decision, ...output };
}
